#!/usr/bin/env node
// loadam against real public APIs — a reality check next to the synthetic
// benchmark. Non-gating: public sandboxes change and go down.
//
//   node bench/real.mjs                 every API
//   node bench/real.mjs --only pokeapi  a subset
//   node bench/real.mjs --strict        exit 1 on unexpected failures
//
// Only gentle traffic: the smoke test (1 VU × 1 iteration) and a read-only
// diff. Never load tests: these are shared services.
//
// Each API lists failures already traced to the API itself (reproduced with
// curl using the spec's own examples). Anything else is "unexpected" and
// worth a look: a loadam bug, or the API changed.
//
// Needs a built CLI (`pnpm build`), k6 on PATH, and network access.

import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(resolve(here, ".."), "packages/cli/dist/bin.js");

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const only = opt("--only")?.split(",");
const strict = args.includes("--strict");

const APIS = [
  {
    name: "petstore3",
    spec: "https://petstore3.swagger.io/api/v3/openapi.json",
    target: "https://petstore3.swagger.io/api/v3",
    known: {
      getInventory: "API answers 500 to a bare GET",
      createUser: "API answers 500 even to the spec's own example body",
      createUsersWithListInput: "same 500 as createUser",
      getUserByName: "the user was never created (createUser 500)",
      updateUser: "the user was never created (createUser 500)",
      deleteUser: "the user was never created (createUser 500)",
      updatePetWithForm: "API requires the `name` query param the spec marks optional",
    },
  },
  {
    name: "fakerest",
    spec: "https://fakerestapi.azurewebsites.net/swagger/v1/swagger.json",
    target: "https://fakerestapi.azurewebsites.net",
    // FakeRESTApi echoes creates without storing them, so the new id 404s.
    known: Object.fromEntries(
      ["Activities", "Authors", "Books", "CoverPhotos", "Users"].map((c) => [
        `get_api_v1_${c}_id`,
        "API does not persist creates; the created id 404s",
      ]),
    ),
  },
  {
    name: "pokeapi",
    spec: "https://raw.githubusercontent.com/PokeAPI/pokeapi/master/openapi.yml",
    target: "https://pokeapi.co",
    known: {},
  },
];

function run(cmd, argv, { cwd, env, timeoutMs = 300_000 } = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, argv, { cwd, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ code: -1, stdout, stderr: String(err) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
}

async function runApi(api, outDir) {
  const dir = join(outDir, api.name);
  await mkdir(dir, { recursive: true });
  const resp = await fetch(api.spec).catch((err) => ({ ok: false, status: String(err) }));
  if (!resp.ok) return { name: api.name, error: `spec download failed (${resp.status})` };
  const specPath = join(dir, api.spec.endsWith(".yml") ? "spec.yml" : "spec.json");
  await writeFile(specPath, await resp.text());

  const k6Dir = join(dir, "k6");
  const gen = await run(
    "node",
    [
      CLI,
      "test",
      specPath,
      "--target",
      api.target,
      "--mode",
      "skip",
      "--no-interactive",
      "--json",
      "-o",
      k6Dir,
    ],
    { cwd: dir },
  );
  if (gen.code !== 0) return { name: api.name, error: `loadam test failed:\n${gen.stderr}` };

  const k6Out = join(dir, "k6.json");
  const k6 = await run(
    "k6",
    ["run", "--quiet", "--no-summary", "--out", `json=${k6Out}`, "smoke.js"],
    {
      cwd: k6Dir,
      env: { BASE_URL: api.target },
    },
  );
  await writeFile(join(dir, "k6.log"), k6.stdout + k6.stderr);
  const points = (await readFile(k6Out, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((l) => l.type === "Point" && l.metric === "http_reqs")
    .map((l) => l.data.tags);
  if (points.length === 0) return { name: api.name, error: `k6 sent no requests:\n${k6.stderr}` };

  const failures = points
    .filter((t) => !(+t.status >= 200 && +t.status < 300))
    .map((t) => ({ op: t.name, status: +t.status, method: t.method, known: api.known[t.name] }));

  const diff = await run(
    "node",
    [CLI, "diff", specPath, "--target", api.target, "--json", "--fail-on", "never"],
    {
      cwd: dir,
    },
  );
  let drift = null;
  try {
    const d = JSON.parse(diff.stdout.slice(diff.stdout.indexOf("{")));
    drift = { probed: d.probed, skipped: d.skipped, ...d.counts };
  } catch {
    drift = { failed: diff.stderr.slice(-500) || "no JSON summary" };
  }
  return {
    name: api.name,
    requests: points.length,
    ok: points.length - failures.length,
    failures,
    drift,
  };
}

async function main() {
  const outDir = join(here, ".out", `real-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  console.error(`real APIs · smoke (1 VU × 1 iteration) + read-only diff · ${outDir}\n`);
  let unexpected = 0;
  for (const api of APIS.filter((a) => !only || only.includes(a.name))) {
    const r = await runApi(api, outDir);
    if (r.error) {
      console.error(`? ${api.name}: ${r.error}\n`);
      continue;
    }
    const surprises = r.failures.filter((f) => !f.known);
    unexpected += surprises.length;
    console.error(
      `${surprises.length ? "✗" : "✓"} ${r.name}: ${r.ok}/${r.requests} smoke requests 2xx · ${r.failures.length - surprises.length} known API-side · ${surprises.length} unexpected`,
    );
    for (const f of surprises) console.error(`    unexpected ${f.status}  ${f.method} ${f.op}`);
    for (const f of r.failures.filter((x) => x.known))
      console.error(`    known      ${f.status}  ${f.method} ${f.op} — ${f.known}`);
    const d = r.drift;
    console.error(
      d.failed
        ? `    diff failed: ${d.failed}`
        : `    diff: ${d.probed} probed · ${d.skipped} skipped · ${d.error} error · ${d.warning} warning · ${d.info} info`,
    );
    console.error("");
  }
  if (strict && unexpected) process.exitCode = 1;
}

await main();
