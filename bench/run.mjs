#!/usr/bin/env node
// loadam accuracy benchmark.
//
//   node bench/run.mjs                    run every target, compare to baseline
//   node bench/run.mjs --only blog,orders run a subset
//   node bench/run.mjs --save-baseline    write results as the new baseline
//   node bench/run.mjs --json             print the results JSON only
//
// Needs a built CLI (`pnpm build`) and k6 on PATH for smoke scoring.
// See bench/README.md for what each metric means.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSpec, normalize, operations, startServer } from "./lib/api.mjs";
import { KEY_PASS, benchCerts } from "./lib/tls.mjs";
import { targets } from "./targets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const CLI = join(root, "packages/cli/dist/bin.js");
const BASELINE = join(here, "baseline.json");

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const jsonOnly = flag("--json");
const only = opt("--only")?.split(",");
const log = (...a) => {
  if (!jsonOnly) console.error(...a);
};

function run(cmd, argv, { cwd, env, timeoutMs = 180_000 } = {}) {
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

async function which(bin) {
  const r = await run("sh", ["-c", `command -v ${bin}`]);
  return r.code === 0;
}

/**
 * The mTLS target's client certificate: CLI flags for loadam, env and flags
 * for running the rig's k6 scripts by hand, and the bench CA for Node.
 */
function tlsOf(t) {
  if (t.auth?.scheme !== "mtls")
    return { cli: [], noCertCli: [], k6Env: {}, k6Args: [], nodeEnv: {} };
  const c = benchCerts();
  // encryptedKey: the PKCS#8-encrypted copy, with its passphrase in TLS_KEY_PASS.
  const key = t.auth.encryptedKey ? c.clientKeyEncrypted : c.clientKey;
  const pass = t.auth.encryptedKey ? { TLS_KEY_PASS: KEY_PASS } : {};
  return {
    // --insecure: k6 can't be told to trust the bench CA.
    cli: [
      "--cert",
      c.clientCert,
      "--key",
      key,
      ...(t.auth.encryptedKey ? ["--key-pass-env", "TLS_KEY_PASS"] : []),
      "--insecure",
    ],
    noCertCli: ["--insecure"],
    cliEnv: pass,
    // Running k6 by hand needs a key in a format k6 reads (loadam test converts it itself).
    k6Env: {
      LOADAM_TLS_CERT: c.clientCert,
      LOADAM_TLS_KEY: t.auth.encryptedKey ? c.clientKeyLegacy : key,
      ...(t.auth.encryptedKey ? { LOADAM_TLS_KEY_PASS: KEY_PASS } : {}),
    },
    k6Args: ["--insecure-skip-tls-verify"],
    nodeEnv: { NODE_EXTRA_CA_CERTS: c.ca, ...pass },
  };
}

const pct = (n, d) => (d === 0 ? null : Math.round((n / d) * 1000) / 10);

// ─── smoke ────────────────────────────────────────────────────────────────

async function scoreSmoke(t, specPath, work) {
  const server = await startServer(t);
  try {
    const usersArgs = [];
    if (t.users) {
      await writeFile(join(work, "users.csv"), t.users);
      usersArgs.push("--users", join(work, "users.csv"));
    }
    const gen = await run(
      process.execPath,
      [
        CLI,
        "test",
        specPath,
        "--target",
        server.url,
        "--mode",
        "skip",
        "--no-interactive",
        "--json",
        "-o",
        join(work, "loadam-out/k6"),
        ...usersArgs,
        ...tlsOf(t).cli,
      ],
      { cwd: work, env: tlsOf(t).cliEnv ?? {} },
    );
    if (gen.code !== 0) return { error: `loadam test failed: ${gen.stderr.slice(0, 500)}` };
    const k6 = await run("k6", ["run", "--quiet", "--no-summary", ...tlsOf(t).k6Args, "smoke.js"], {
      cwd: join(work, "loadam-out/k6"),
      env: { BASE_URL: server.url, ...(t.env ?? {}), ...tlsOf(t).k6Env },
    });
    await writeFile(join(work, "k6.log"), `${k6.stdout}\n${k6.stderr}`);
    if (k6.code !== 0 && server.log.length === 0) {
      return { error: `k6 sent no requests (exit ${k6.code}); see ${join(work, "k6.log")}` };
    }
    return summarizeSmoke(t, server.log);
  } finally {
    await server.close();
  }
}

function summarizeSmoke(t, entries) {
  const ops = operations(t);
  const perOp = {};
  for (const op of ops) {
    const hits = entries.filter((e) => e.op === op.key);
    perOp[op.key] = {
      reached: hits.length > 0,
      ok: hits.some((e) => e.status >= 200 && e.status < 300),
      statuses: hits.map((e) => e.status),
      fakeIds: hits.filter((e) => e.pathIds.some((p) => !p.real)).length,
      fakeFks: hits.filter((e) => e.fks.some((f) => !f.real)).length,
      rejected: hits.filter((e) => e.validation).map((e) => e.validation),
    };
  }
  const withIds = entries.filter((e) => e.pathIds.length > 0);
  const withFks = entries.filter((e) => e.fks.length > 0);
  const okOps = Object.values(perOp).filter((o) => o.ok).length;
  return {
    ops: ops.length,
    okOps,
    successPct: pct(okOps, ops.length),
    requests: entries.length,
    unroutedRequests: entries.filter((e) => !e.op).length,
    idRequests: withIds.length,
    fakeIdRequests: withIds.filter((e) => e.pathIds.some((p) => !p.real)).length,
    fkRequests: withFks.length,
    fakeFkRequests: withFks.filter((e) => e.fks.some((f) => !f.real)).length,
    validationRejects: entries.filter((e) => e.validation).length,
    authRejects: entries.filter((e) => e.authRejected).length,
    credsLeaked: entries.filter((e) => e.leakedCreds).length,
    serverErrors: entries.filter((e) => e.status >= 500).length,
    perOp,
  };
}

// ─── load (auth targets) ──────────────────────────────────────────────────

// Short enough for CI, long enough that 8s tokens expire twice.
const LOAD_STAGES = ["4s:4", "16s:4"];

/** Run the rig scoreSmoke generated under a short load. Every 401 is a credential loadam let lapse. */
async function scoreLoad(t, work) {
  const server = await startServer(t);
  try {
    const k6 = await run(
      "k6",
      [
        "run",
        "--quiet",
        "--no-summary",
        ...tlsOf(t).k6Args,
        ...LOAD_STAGES.flatMap((s) => ["--stage", s]),
        "load.js",
      ],
      {
        cwd: join(work, "loadam-out/k6"),
        env: { BASE_URL: server.url, ...(t.env ?? {}), ...tlsOf(t).k6Env },
        timeoutMs: 120_000,
      },
    );
    await writeFile(join(work, "k6-load.log"), `${k6.stdout}\n${k6.stderr}`);
    const entries = server.log;
    const work_ = entries.filter((e) => e.op && !e.op.startsWith("__"));
    if (work_.length === 0) return { error: `load run sent no requests (exit ${k6.code})` };
    const expectedUsers = t.users ? t.users.trim().split("\n").length - 1 : 0;
    const users = new Set(entries.filter((e) => e.user).map((e) => e.user)).size;
    return {
      requests: work_.length,
      authRejects: entries.filter((e) => e.authRejected).length,
      credsLeaked: entries.filter((e) => e.leakedCreds).length,
      // Logins / token fetches: more than the VU count means tokens were renewed.
      authCalls: entries.filter((e) => e.op === "__login" || e.op === "__token").length,
      users,
      userPoolMisses: expectedUsers ? Math.max(0, Math.min(expectedUsers, 4) - users) : 0,
    };
  } finally {
    await server.close();
  }
}

/** Wrong credentials must stop `loadam test` with exit 2 before any load is sent. */
async function scoreBadCreds(t, specPath, work) {
  const server = await startServer(t);
  try {
    const r = await run(
      process.execPath,
      [
        CLI,
        "test",
        specPath,
        "--target",
        server.url,
        "--mode",
        "smoke",
        "--no-interactive",
        "--json",
        "-o",
        join(work, "bad/k6"),
        // The mTLS target's wrong credentials: no client certificate at all.
        ...tlsOf(t).noCertCli,
      ],
      { cwd: join(work), env: { ...(t.env ?? {}), ...(t.badEnv ?? {}) } },
    );
    const ops = server.log.filter((e) => e.op && !e.op.startsWith("__"));
    // The preflight probe (one GET) may reach an op; the flow must not.
    return { exit: r.code, stopped: r.code === 2 && ops.length <= 1, opRequests: ops.length };
  } finally {
    await server.close();
  }
}

// ─── drift ────────────────────────────────────────────────────────────────

async function findFindings(work) {
  const dir = join(work, "loadam-out/sessions");
  if (!existsSync(dir)) return null;
  for (const id of await readdir(dir)) {
    const f = join(dir, id, "findings.json");
    if (existsSync(f)) return JSON.parse(await readFile(f, "utf8"));
  }
  return null;
}

async function scoreDrift(t, specPath, work) {
  const server = await startServer(t, { minSeed: 2 });
  try {
    const r = await run(
      process.execPath,
      [
        CLI,
        "diff",
        specPath,
        "--target",
        server.url,
        "--json",
        "--fail-on",
        "never",
        ...tlsOf(t).cli.filter((a) => a !== "--insecure"),
      ],
      { cwd: work, env: { ...(t.env ?? {}), ...tlsOf(t).nodeEnv } },
    );
    const data = await findFindings(work);
    if (!data)
      return {
        error: `loadam diff produced no findings.json (exit ${r.code}): ${r.stderr.slice(0, 500)}`,
      };

    const readOps = operations(t).filter((o) => o.method === "GET");
    const probed = readOps.filter((o) => server.log.some((e) => e.op === o.key));
    const probedReal = readOps.filter((o) =>
      server.log.some((e) => e.op === o.key && !e.authRejected && e.pathIds.every((p) => p.real)),
    );

    const expected = t.drift ?? [];
    const got = data.findings.map((f) => ({
      op: `${f.method} ${f.path}`,
      kind: f.kind,
      message: f.message,
    }));
    const same = (a, b) => a.op === b.op && a.kind === b.kind;
    const found = expected.filter((e) => got.some((g) => same(e, g)));
    const missed = expected.filter((e) => !got.some((g) => same(e, g)));
    const falsePositives = got.filter((g) => !expected.some((e) => same(e, g)));

    return {
      readOps: readOps.length,
      probed: probed.length,
      probedWithRealIds: probedReal.length,
      coveragePct: pct(probedReal.length, readOps.length),
      skipped: data.skipped.length,
      expected: expected.length,
      found: found.length,
      missed,
      falsePositives,
    };
  } finally {
    await server.close();
  }
}

// ─── report ───────────────────────────────────────────────────────────────

function totals(results) {
  const smoke = results.filter((r) => r.smoke && !r.smoke.error).map((r) => r.smoke);
  const drift = results.filter((r) => r.drift && !r.drift.error).map((r) => r.drift);
  const load = results.filter((r) => r.load && !r.load.error).map((r) => r.load);
  const bad = results.filter((r) => r.badCreds).map((r) => r.badCreds);
  const sum = (xs, k) => xs.reduce((a, x) => a + (x[k] ?? 0), 0);
  const expected = sum(drift, "expected");
  return {
    smokeSuccessPct: pct(sum(smoke, "okOps"), sum(smoke, "ops")),
    fakeIdPct: pct(sum(smoke, "fakeIdRequests"), sum(smoke, "idRequests")),
    fakeFkPct: pct(sum(smoke, "fakeFkRequests"), sum(smoke, "fkRequests")),
    authRejects: sum(smoke, "authRejects"),
    loadAuthRejects: sum(load, "authRejects"),
    credsLeaked: sum(smoke, "credsLeaked") + sum(load, "credsLeaked"),
    userPoolMisses: sum(load, "userPoolMisses"),
    badCredsMissed: bad.filter((b) => !b.stopped).length,
    driftCoveragePct: pct(sum(drift, "probedWithRealIds"), sum(drift, "readOps")),
    driftRecallPct: pct(sum(drift, "found"), expected),
    driftFalsePositives: drift.reduce((a, d) => a + d.falsePositives.length, 0),
    errors: results.filter((r) => r.smoke?.error || r.drift?.error || r.load?.error).length,
  };
}

// Direction each headline metric should move.
const BETTER = {
  smokeSuccessPct: "up",
  fakeIdPct: "down",
  fakeFkPct: "down",
  authRejects: "down",
  loadAuthRejects: "down",
  credsLeaked: "down",
  userPoolMisses: "down",
  badCredsMissed: "down",
  driftCoveragePct: "up",
  driftRecallPct: "up",
  driftFalsePositives: "down",
  errors: "down",
};

const LABELS = {
  smokeSuccessPct: "Smoke: ops with a 2xx",
  fakeIdPct: "Smoke: requests using made-up path IDs",
  fakeFkPct: "Smoke: bodies referencing made-up IDs",
  authRejects: "Smoke: requests rejected for auth (401)",
  loadAuthRejects: "Load: requests rejected for auth (401)",
  credsLeaked: "Credentials sent to public routes",
  userPoolMisses: "Load: VUs not given their own user",
  badCredsMissed: "Wrong credentials not stopped up front",
  driftCoveragePct: "Diff: GET ops reached with real IDs",
  driftRecallPct: "Diff: planted drift found",
  driftFalsePositives: "Diff: false-positive findings",
  errors: "Benchmark errors",
};

const fmt = (v, k) =>
  v === null || v === undefined ? "n/a" : k.endsWith("Pct") ? `${v}%` : String(v);

function printReport(results, tot, base) {
  const line = (s = "") => console.log(s);
  line();
  line("Per target");
  line("──────────");
  for (const r of results) {
    line(`${r.target}  —  ${r.tests}`);
    if (r.smoke?.error) line(`  smoke: ERROR ${r.smoke.error}`);
    else if (r.smoke) {
      const s = r.smoke;
      line(
        `  smoke: ${s.okOps}/${s.ops} ops ok (${s.successPct}%) · fake path IDs ${s.fakeIdRequests}/${s.idRequests} · fake body refs ${s.fakeFkRequests}/${s.fkRequests} · 401s ${s.authRejects} · 422s ${s.validationRejects} · 5xx ${s.serverErrors}${s.credsLeaked ? ` · creds to public routes ${s.credsLeaked}` : ""}`,
      );
      for (const [k, o] of Object.entries(s.perOp)) {
        if (!o.ok) line(`    ✗ ${k}  statuses=[${o.statuses.join(",") || "never called"}]`);
      }
    }
    if (r.load?.error) line(`  load:  ERROR ${r.load.error}`);
    else if (r.load) {
      const l = r.load;
      line(
        `  load:  ${l.requests} requests · 401s ${l.authRejects} · logins/token fetches ${l.authCalls} · users ${l.users} · creds to public routes ${l.credsLeaked}`,
      );
    }
    if (r.badCreds)
      line(
        `  wrong creds: exit ${r.badCreds.exit} · ${r.badCreds.stopped ? "stopped before load" : `NOT stopped (${r.badCreds.opRequests} op requests)`}`,
      );
    if (r.drift?.error) line(`  diff:  ERROR ${r.drift.error}`);
    else if (r.drift) {
      const d = r.drift;
      line(
        `  diff:  reached ${d.probedWithRealIds}/${d.readOps} GET ops with real IDs · drift found ${d.found}/${d.expected} · false positives ${d.falsePositives.length}`,
      );
      for (const m of d.missed) line(`    missed   ${m.kind} on ${m.op}`);
      for (const f of d.falsePositives) line(`    spurious ${f.kind} on ${f.op}: ${f.message}`);
    }
    line();
  }

  line("Headline");
  line("────────");
  let regressed = false;
  for (const k of Object.keys(LABELS)) {
    const now = tot[k];
    let delta = "";
    if (base && base[k] !== undefined && base[k] !== null && now !== null) {
      const diff = Math.round((now - base[k]) * 10) / 10;
      if (diff !== 0) {
        const good = BETTER[k] === "up" ? diff > 0 : diff < 0;
        if (!good) regressed = true;
        delta = `  (${diff > 0 ? "+" : ""}${diff} vs baseline ${good ? "✓" : "✗"})`;
      }
    }
    line(`  ${LABELS[k].padEnd(42)} ${fmt(now, k).padStart(6)}${delta}`);
  }
  line();
  return regressed;
}

// ─── main ─────────────────────────────────────────────────────────────────

async function main() {
  if (!existsSync(CLI)) {
    console.error(`Built CLI not found at ${CLI}. Run \`pnpm build\` first.`);
    process.exit(2);
  }
  const hasK6 = await which("k6");
  if (!hasK6) log("k6 not on PATH: smoke scoring will be skipped.");

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outRoot = join(here, ".out", stamp);
  const selected = targets.filter((t) => !only || only.includes(t.name));
  if (selected.length === 0) {
    console.error(
      `No targets match --only ${only}. Known: ${targets.map((t) => t.name).join(", ")}`,
    );
    process.exit(2);
  }

  const results = [];
  for (const raw of selected) {
    const t = normalize(raw);
    const work = join(outRoot, t.name);
    await mkdir(work, { recursive: true });
    const specPath = join(work, "openapi.json");
    await writeFile(specPath, JSON.stringify(buildSpec(t), null, 2));
    if (t.config)
      await writeFile(join(work, "loadam.config.json"), JSON.stringify(t.config, null, 2));
    log(`▸ ${t.name}`);
    const r = { target: t.name, tests: t.tests };
    if (t.smoke && hasK6) r.smoke = await scoreSmoke(t, specPath, work);
    if (t.load && hasK6 && r.smoke && !r.smoke.error) r.load = await scoreLoad(t, work);
    if ((t.badEnv || t.auth?.scheme === "mtls") && hasK6)
      r.badCreds = await scoreBadCreds(t, specPath, work);
    r.drift = await scoreDrift(t, specPath, work);
    results.push(r);
  }

  const tot = totals(results);
  const report = { createdAt: new Date().toISOString(), totals: tot, results };
  await writeFile(join(outRoot, "results.json"), JSON.stringify(report, null, 2));

  const base = existsSync(BASELINE) ? JSON.parse(await readFile(BASELINE, "utf8")).totals : null;
  if (jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const regressed = printReport(results, tot, only ? null : base);
    console.log(`Full results: ${join(outRoot, "results.json")}`);
    if (regressed) process.exitCode = 1;
  }

  if (flag("--save-baseline")) {
    if (only) {
      console.error("Refusing to save a baseline from a partial run (--only).");
      process.exit(2);
    }
    await writeFile(
      BASELINE,
      `${JSON.stringify({ createdAt: report.createdAt, totals: tot, results }, null, 2)}\n`,
    );
    log(`Saved baseline to ${BASELINE}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
