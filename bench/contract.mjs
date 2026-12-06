#!/usr/bin/env node
// loadam contract benchmark: does the generated Schemathesis suite find
// planted bugs, and stay quiet on correct APIs?
//
//   node bench/contract.mjs                 every target
//   node bench/contract.mjs --only widgets  a subset
//   node bench/contract.mjs --json          results JSON only
//   node bench/contract.mjs --bad-creds     negative control: wrong credentials, so
//                                           every auth target must show findings
//
// Needs a built CLI (`pnpm build`) and a Python with schemathesis 4 + pytest
// + python-dotenv. Set LOADAM_BENCH_PYTHON to it; otherwise `python3` is tried.
// Without one the benchmark is skipped (exit 0), so it never blocks CI that
// has no Python.

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSpec, normalize, startServer } from "./lib/api.mjs";
import { benchCerts } from "./lib/tls.mjs";
import { targets as allTargets } from "./targets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(resolve(here, ".."), "packages/cli/dist/bin.js");

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const jsonOnly = args.includes("--json");
const badCreds = args.includes("--bad-creds");
const only = opt("--only")?.split(",");
const EXAMPLES = Number(opt("--examples") ?? 10);
const log = (...a) => {
  if (!jsonOnly) console.error(...a);
};

// Correct APIs: every finding here is a false positive.
const CLEAN = [
  "petstore",
  "accounts",
  "blog",
  "orders",
  "vault",
  "tokens",
  // Auth: the suite must get through each scheme, or it reports 401s as bugs.
  "password",
  "refresh",
  "oidc",
  "mtls",
  "session",
  "cookies",
  "hmac",
  "sigv4",
];

// APIs with planted bugs. Each planted bug names the check code that should
// report it and `where`: the operation's test ("POST /widgets") or
// "stateful". `related` codes are the same bug seen by other checks.
// A stateful test stops at its first failing sequence, so each stateful bug
// gets an API of its own.
const named = (name) => ({ name, type: "string", required: true });
const PLANTED = [
  {
    name: "widgets",
    title: "Widgets (planted bugs)",
    auth: { scheme: "apiKey", in: "header", name: "X-API-Key", value: "k-123" },
    env: { X_API_KEY: "k-123" },
    resources: [
      {
        name: "widget",
        collection: "widgets",
        fields: { name: named("name"), qty: { type: "integer" } },
      },
      { name: "gadget", collection: "gadgets", fields: { name: named("name") } },
    ],
    bugs: {
      publicOps: ["GET /gadgets"],
      crash: (op, body) => op === "POST /widgets" && typeof body.qty === "number" && body.qty < 0,
    },
    mutateResponse(op, status, body) {
      if (op === "GET /widgets/{widgetId}" && status === 200)
        return { status, body: { ...body, qty: String(body.qty ?? 0) } };
      if (op === "PUT /widgets/{widgetId}" && status === 200) return { status: 202, body };
      return undefined;
    },
    planted: [
      {
        id: "crash",
        code: "ST101",
        where: ["POST /widgets", "stateful"],
        what: "500 on negative qty",
        related: ["ST103"],
      },
      {
        id: "schema",
        code: "ST108",
        where: ["GET /widgets/{widgetId}", "stateful"],
        what: "read returns qty as a string",
      },
      {
        id: "status",
        code: "ST103",
        where: ["PUT /widgets/{widgetId}", "stateful"],
        what: "update answers 202, not declared",
      },
      {
        id: "auth",
        code: "ST401",
        where: ["GET /gadgets", "stateful"],
        what: "list ignores the API key",
        related: ["ST201", "ST203"],
      },
    ],
  },
  {
    name: "zombies",
    title: "Zombies (planted use-after-delete)",
    resources: [{ name: "zombie", collection: "zombies", fields: { name: named("name") } }],
    bugs: { keepOnDelete: ["zombie"] },
    planted: [
      {
        id: "use-after-free",
        code: "ST301",
        where: ["stateful"],
        what: "DELETE says 204 but the record stays readable",
      },
    ],
  },
  {
    name: "ghosts",
    title: "Ghosts (planted lost create)",
    resources: [{ name: "ghost", collection: "ghosts", fields: { name: named("name") } }],
    bugs: { forgetCreated: ["ghost"] },
    planted: [
      {
        id: "lost-create",
        code: "ST302",
        where: ["stateful"],
        what: "POST says 201 but the record 404s",
      },
    ],
  },
];

function run(cmd, argv, { cwd, env, timeoutMs = 600_000 } = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, argv, { cwd, env: { ...process.env, ...env } });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ code: -1, out: String(err) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

async function findPython() {
  const py = process.env.LOADAM_BENCH_PYTHON ?? "python3";
  const r = await run(py, [
    "-c",
    "import schemathesis, pytest, dotenv; from importlib.metadata import version; print(version('schemathesis'))",
  ]);
  const v = r.out.trim().split("\n").pop();
  if (r.code !== 0 || !/^4\./.test(v))
    return {
      py,
      ok: false,
      why: r.code === 0 ? `schemathesis ${v}` : "schemathesis/pytest/python-dotenv not importable",
    };
  return { py, ok: true, version: v };
}

/** pytest output → { "POST /widgets": Set(codes), stateful: Set(codes) } */
export function parseFindings(out) {
  const found = {};
  const sections = out.split(/\n_{3,} (.+?) _{3,}\n/);
  for (let i = 1; i < sections.length; i += 2) {
    const name = sections[i];
    const m = name.match(/test_contract\[(.+)\]/);
    const where = m ? m[1] : /stateful/i.test(name) ? "stateful" : name;
    const codes = new Set([...sections[i + 1].matchAll(/(?:- |❌ )(ST\d{3}) /g)].map((x) => x[1]));
    found[where] = new Set([...(found[where] ?? []), ...codes]);
  }
  // A failed test without a check code crashed (a connection or TLS error, say):
  // count it, or a broken run would read as a clean one. A test can print
  // several sections (stateful nests one), so this is judged per test.
  for (const [where, codes] of Object.entries(found)) if (!codes.size) codes.add("error");
  return found;
}

async function runTarget(def, py, outDir) {
  const t = normalize(def);
  const dir = join(outDir, t.name);
  await mkdir(dir, { recursive: true });
  const specPath = join(dir, "openapi.json");
  await writeFile(specPath, JSON.stringify(buildSpec(t), null, 2));
  if (t.config) await writeFile(join(dir, "loadam.config.json"), JSON.stringify(t.config, null, 2));
  // mTLS target: the client certificate, and the bench CA for Python to trust.
  const certs = t.auth?.scheme === "mtls" ? benchCerts() : null;
  const certArgs = certs ? ["--cert", certs.clientCert, "--key", certs.clientKey] : [];
  const certEnv = certs
    ? {
        LOADAM_TLS_CERT: certs.clientCert,
        LOADAM_TLS_KEY: certs.clientKey,
        REQUESTS_CA_BUNDLE: certs.ca,
      }
    : {};
  const server = await startServer(t, { minSeed: 2 });
  const started = Date.now();
  try {
    const gen = await run(
      "node",
      [
        CLI,
        "contract",
        specPath,
        "-o",
        join(dir, "suite"),
        "--target",
        server.url,
        "--examples",
        String(EXAMPLES),
        ...certArgs,
      ],
      { cwd: dir },
    );
    if (gen.code !== 0) return { name: t.name, error: `loadam contract failed:\n${gen.out}` };
    const r = await run(py, ["-m", "pytest", "-q", "-p", "no:cacheprovider", "--tb=short"], {
      cwd: join(dir, "suite"),
      env: {
        BASE_URL: server.url,
        ...(t.env ?? {}),
        ...(badCreds ? (t.badEnv ?? {}) : {}),
        ...certEnv,
      },
    });
    await writeFile(join(dir, "pytest.log"), r.out);
    // pytest: 0 = all passed, 1 = some failed; anything else is a broken run.
    if (r.code !== 0 && r.code !== 1)
      return { name: t.name, error: `pytest did not run:\n${r.out.slice(-2000)}` };
    const findings = parseFindings(r.out);
    // Schemathesis doesn't count a 401 on every call as a failure, so a suite that never got
    // through auth could pass. Every gated operation must get past auth at least once.
    if (t.auth) {
      const seen = new Map();
      for (const e of server.log) {
        if (!e.op || e.op.startsWith("__")) continue;
        const s = seen.get(e.op) ?? { ok: 0, rejected: 0 };
        if (e.authRejected) s.rejected++;
        else s.ok++;
        seen.set(e.op, s);
      }
      for (const [op, s] of seen)
        if (s.rejected > 0 && s.ok === 0)
          findings[op] = new Set([...(findings[op] ?? []), "never-authenticated"]);
    }
    return { name: t.name, findings, seconds: (Date.now() - started) / 1000 };
  } finally {
    await server.close();
  }
}

const fmt = (f) =>
  Object.entries(f)
    .map(([w, c]) => `${w}: ${[...c].join(",")}`)
    .join("; ");

async function main() {
  const python = await findPython();
  if (!python.ok) {
    log(`contract benchmark skipped: ${python.py} — ${python.why}. Set LOADAM_BENCH_PYTHON.`);
    if (jsonOnly) console.log(JSON.stringify({ skipped: python.why }));
    return;
  }
  const outDir = join(here, ".out", `contract-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  const want = (n) => !only || only.includes(n);
  const clean = allTargets.filter((t) => CLEAN.includes(t.name) && want(t.name));
  log(`schemathesis ${python.version} · ${EXAMPLES} examples/op · ${outDir}\n`);

  const results = { clean: [], planted: [], unexplained: [], errors: [] };
  for (const def of clean) {
    const r = await runTarget(def, python.py, outDir);
    if (r.error) {
      log(`✗ ${r.name}: ${r.error}`);
      results.errors.push({ name: r.name, error: r.error });
      continue;
    }
    const fps = Object.values(r.findings).reduce((n, c) => n + c.size, 0);
    log(
      `${fps ? "✗" : "✓"} ${r.name}: ${fps} false positive(s) ${fps ? `— ${fmt(r.findings)}` : ""} (${r.seconds.toFixed(0)}s)`,
    );
    results.clean.push({ name: r.name, falsePositives: fps, findings: fmt(r.findings) });
  }

  for (const def of PLANTED.filter((p) => want(p.name))) {
    const r = await runTarget(def, python.py, outDir);
    if (r.error) {
      log(`✗ ${def.name}: ${r.error}`);
      results.errors.push({ name: def.name, error: r.error });
      continue;
    }
    log(`${def.name} (${r.seconds.toFixed(0)}s)`);
    const explained = new Set();
    for (const bug of def.planted) {
      const hit = bug.where.find((w) => r.findings[w]?.has(bug.code));
      for (const w of bug.where)
        for (const c of [bug.code, ...(bug.related ?? [])]) explained.add(`${w}|${c}`);
      log(
        `  ${hit ? "✓" : "✗"} ${bug.id.padEnd(15)} ${bug.code} ${bug.what}${hit ? ` (found by ${hit})` : ""}`,
      );
      results.planted.push({
        target: def.name,
        id: bug.id,
        code: bug.code,
        found: !!hit,
        by: hit ?? null,
      });
    }
    const other = Object.entries(r.findings).flatMap(([w, c]) =>
      [...c].filter((code) => !explained.has(`${w}|${code}`)).map((code) => `${w}: ${code}`),
    );
    if (other.length) log(`  unexplained findings: ${other.join("; ")}`);
    results.unexplained.push(...other.map((o) => `${def.name} ${o}`));
  }

  const found = results.planted.filter((p) => p.found).length;
  const fps = results.clean.reduce((n, c) => n + (c.falsePositives ?? 0), 0);
  results.summary = {
    plantedFound: found,
    planted: results.planted.length,
    falsePositives: fps,
    unexplained: results.unexplained.length,
    errors: results.errors.length,
  };
  log(
    `\nplanted bugs found: ${found}/${results.summary.planted} · false positives on clean APIs: ${fps}`,
  );
  if (jsonOnly) console.log(JSON.stringify(results, null, 2));
  if (results.summary.errors) process.exitCode = 1;
}

await main();
