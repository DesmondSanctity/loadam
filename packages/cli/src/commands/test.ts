import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type IR, fromOpenApiFile, parseIR } from "@loadam/core";
import { inferResourceGraph } from "@loadam/graph";
import { compileK6 } from "@loadam/test-k6";
import type { Command } from "commander";
import { type ActiveSession, createSession } from "../session/index.js";
import { CONFIG_OPTION_HELP, applyUserConfig } from "../util/config.js";
import { withFriendlyErrors } from "../util/errors.js";
import {
  type RunMode,
  confirmContinue,
  isInteractive,
  promptForAuthEnv,
  promptForMode,
  readEnvFile,
  writeEnvFile,
} from "../util/interactive.js";
import { digestK6Summary, envForRun, findK6Binary, runK6 } from "../util/k6.js";
import { makeOutput } from "../util/output.js";
import { resolveTarget } from "../util/target.js";
import {
  type ClientCert,
  TLS_FLAG_HELP,
  clientCertEnv,
  keyForK6,
  missingCertWarning,
  resolveClientCert,
} from "../util/tls.js";

const VALID_MODES: RunMode[] = ["smoke", "load", "both", "skip"];

interface TestOptions {
  config?: string;
  output: string;
  target?: string;
  fixtureSize?: string;
  seed?: string;
  json?: boolean;
  mode?: string;
  /** Commander binds `--no-interactive` to `opts.interactive = false` (default true). */
  interactive?: boolean;
  users?: string;
  /** `--no-preflight` sets this to false. */
  preflight?: boolean;
  cert?: string;
  key?: string;
  keyPassEnv?: string;
  insecure?: boolean;
}

/** k6's exit code when a script calls exec.test.abort() — our auth preflight does. */
const K6_ABORTED = 108;
/** Peak VUs of the generated load.js. */
const LOAD_VUS = 10;
/** Length of the generated load.js, in seconds. */
const LOAD_SECONDS = 75;

export function registerTestCommand(program: Command): void {
  program
    .command("test")
    .description("Compile an OpenAPI spec into a runnable k6 test rig (smoke + load).")
    .argument("<spec>", "path to OpenAPI 3.x spec (YAML or JSON)")
    .option("-o, --output <dir>", "output directory for the generated rig", "./loadam-out/k6")
    .option(
      "--target <url>",
      "override base URL baked into config.js (env BASE_URL still wins at runtime)",
    )
    .option("--fixture-size <n>", "number of fixtures per slot", "10")
    .option("--seed <n>", "deterministic seed for fixture generation", "1")
    .option(
      "--mode <mode>",
      "run after generating: smoke | load | both | skip (default: prompt if interactive, skip otherwise)",
    )
    .option("--no-interactive", "disable all prompts (CI mode)", false)
    .option("--config <path>", CONFIG_OPTION_HELP)
    .option(
      "--users <csv>",
      "one user per VU: a CSV whose header row names env vars (e.g. API_USER,API_PASS)",
    )
    .option("--no-preflight", "skip the auth check k6 runs before sending load")
    .option("--cert <pem>", TLS_FLAG_HELP.cert)
    .option("--key <pem>", TLS_FLAG_HELP.key)
    .option("--key-pass-env <var>", TLS_FLAG_HELP.keyPassEnv)
    .option("--insecure", "don't verify the API's TLS certificate (self-signed test servers)")
    .option("--json", "emit a single JSON summary on stdout (CI mode)", false)
    .action(withFriendlyErrors(runTest));
}

export async function runTest(spec: string, opts: TestOptions): Promise<void> {
  const out = makeOutput(!!opts.json);
  const specPath = resolve(spec);
  out.start(`Parsing OpenAPI spec: ${specPath}`);

  const specSource = await readFile(specPath, "utf8");
  const ir = await fromOpenApiFile(specPath);
  inferResourceGraph(ir);
  const loaded = await applyUserConfig(ir, specPath, opts.config);
  parseIR(ir);
  const clientCert = await resolveClientCert(opts, loaded);
  out.success(`Parsed ${ir.operations.length} operation${ir.operations.length === 1 ? "" : "s"}`);
  reportLogin(ir, out);
  if (clientCert) out.info(`  Client certificate: ${clientCert.cert}`);
  const certWarning = missingCertWarning(ir, clientCert);
  if (certWarning) out.warn(certWarning);
  if (opts.insecure) out.warn("--insecure: the API's TLS certificate won't be verified.");

  const fixtureSize = Number.parseInt(opts.fixtureSize ?? "10", 10);
  const seed = Number.parseInt(opts.seed ?? "1", 10);
  const target = resolveTarget(opts.target);

  out.start(
    `Generating k6 scripts for ${ir.operations.length} operation${ir.operations.length === 1 ? "" : "s"}…`,
  );
  const result = compileK6(ir, {
    baseUrl: target,
    fixtureSize: Number.isFinite(fixtureSize) ? fixtureSize : 10,
    seed: Number.isFinite(seed) ? seed : 1,
  });

  const outDir = resolve(opts.output);
  await mkdir(outDir, { recursive: true });
  for (const [rel, contents] of Object.entries(result.files)) {
    const full = resolve(outDir, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, contents, "utf8");
  }

  const usersSrc =
    opts.users !== undefined
      ? resolve(opts.users)
      : loaded?.config.auth?.users
        ? resolve(dirname(loaded.path), loaded.config.auth.users)
        : undefined;
  let users = 0;
  if (usersSrc) {
    users = await installUsers(usersSrc, outDir);
    out.info(
      `  Users: ${users} from ${usersSrc}${users < LOAD_VUS ? ` (load.js peaks at ${LOAD_VUS} VUs, so some VUs share a user)` : ""}`,
    );
  }

  const fileCount = Object.keys(result.files).length;
  const fixtureCount = Object.keys(result.fixtures.byOperationId).length;
  out.success(`Wrote ${fileCount} files to ${outDir}`);
  out.info(
    `  ${ir.operations.length} operations  ·  ${fixtureCount} ops with fixtures  ·  ${result.fixtures.size} samples each`,
  );

  // Decide interactive vs scripted.
  // Commander sets `opts.interactive` to `false` when `--no-interactive` is
  // passed, and leaves it `undefined` otherwise (so default = enabled).
  const noInteractiveFlag = opts.interactive === false;
  const interactive = !opts.json && isInteractive(noInteractiveFlag);
  const requestedMode = parseModeFlag(opts.mode);

  let envAction: "wrote" | "skipped" | "not-needed" = "not-needed";
  let runResult: { mode: RunMode; smokeExit?: number; loadExit?: number } | null = null;

  // Resolve mode + env first so the session can record both before any run.
  let mode: RunMode;
  if (interactive) {
    if (result.auth.envVars.length > 0) {
      out.step("");
      out.info(
        `Detected ${result.auth.envVars.length} required env var(s): ${result.auth.envVars.join(", ")}`,
      );
      for (const note of result.auth.notes) out.info(`  ${note}`);
      const collected = await promptForAuthEnv(result.auth.envVars, process.env);
      const usedFromShell = result.auth.envVars.filter((v) => process.env[v] && !(v in collected));
      const written = await writeEnvFile(outDir, result.baseUrl, collected);
      envAction = "wrote";
      out.success(`Wrote ${written.path} (mode 0600)`);
      if (usedFromShell.length > 0) {
        out.info(`  Using from shell: ${usedFromShell.join(", ")}`);
      }
      if (written.preserved.length > 0) {
        out.info(`  Preserved existing keys: ${written.preserved.join(", ")}`);
      }
    } else {
      const written = await writeEnvFile(outDir, result.baseUrl, {});
      out.success(`Wrote ${written.path}`);
      envAction = "wrote";
    }
    mode = requestedMode ?? (await promptForMode());
  } else {
    mode = requestedMode ?? "skip";
  }

  // Always archive the run, including skip — generation alone is a recordable event.
  const session: ActiveSession = await createSession({
    command: "test",
    outRoot: getSessionRoot(outDir),
    specPath,
    specSource,
    ir,
    irJson: JSON.stringify(ir, null, 2),
    target: target ?? result.baseUrl,
    envVars: result.auth.envVars,
    flags: {
      mode,
      target: target ?? null,
      fixtureSize,
      seed,
      noInteractive: noInteractiveFlag,
      json: !!opts.json,
      // Only whether a certificate was used: paths stay out of the archive.
      tls: !!clientCert,
      insecure: !!opts.insecure,
    },
    slug: `${mode}-${ir.meta.title ?? "run"}`,
  });
  if (!out.json) out.info(`  Session: ${session.id}`);

  if (mode !== "skip") {
    runResult = await maybeRunWithSession({
      mode,
      cwd: outDir,
      out,
      session,
      interactive,
      preflight: opts.preflight !== false,
      clientCert,
      insecure: !!opts.insecure,
    });
  } else if (!interactive && !out.json) {
    out.step("");
    out.step("Next steps:");
    out.step(`  cd ${opts.output}`);
    out.step("  cp .env.example .env  # fill in credentials");
    out.step("  k6 run smoke.js");
  }

  // Finalize when we didn't run (maybeRunWithSession finalizes itself).
  if (mode === "skip") {
    await session.finalize({
      exitCode: 0,
      thresholds: { passed: [], failed: [] },
      summary: {
        operations: ir.operations.length,
        fixtureOps: fixtureCount,
        files: fileCount,
      },
    });
  }

  out.result({
    command: "test",
    outputDir: outDir,
    files: fileCount,
    operations: ir.operations.length,
    fixtureOps: fixtureCount,
    fixtureSize: result.fixtures.size,
    envVars: result.auth.envVars,
    envAction,
    interactive,
    run: runResult,
    sessionId: session.id,
  });

  if (runResult) {
    if (runResult.smokeExit === K6_ABORTED || runResult.loadExit === K6_ABORTED) {
      // Not a failed test: the credentials were rejected before any load was sent.
      process.exitCode = 2;
    } else if (
      (runResult.smokeExit && runResult.smokeExit !== 0) ||
      (runResult.loadExit && runResult.loadExit !== 0)
    ) {
      process.exitCode = 1;
    }
  }
}

/** Say how the rig will authenticate when the spec has a login operation. */
function reportLogin(ir: IR, out: ReturnType<typeof makeOutput>): void {
  const login = ir.auth.find((p) => p.kind === "login");
  if (login) {
    const op = ir.operations.find((o) => o.id === login.operationId);
    const how = login.source === "config" ? "from loadam.config.json" : "detected in the spec";
    out.info(
      `  Login: each VU logs in via ${op ? `${op.method} ${op.path}` : login.operationId} (${how}) and renews its token.`,
    );
    return;
  }
  const hint = ir.hints.login as { candidates?: string[]; reason?: string } | undefined;
  if (!hint?.candidates?.length) return;
  out.info(
    `  Possible login operation(s): ${hint.candidates.join(", ")}, not used: ${hint.reason}.`,
  );
  out.info(
    `  To log in for tokens, add to loadam.config.json: { "auth": { "login": { "operation": "${hint.candidates[0]}", "body": { "email": "\${API_USER}", "password": "\${API_PASS}" }, "token": "token" } } }`,
  );
}

/** Copy a users CSV into the rig as users.csv. Returns the number of users. */
async function installUsers(src: string, outDir: string): Promise<number> {
  let text: string;
  try {
    text = await readFile(src, "utf8");
  } catch {
    throw new Error(`--users: cannot read ${src}`);
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2)
    throw new Error(`--users: ${src} needs a header row of env var names and at least one user`);
  const header = lines[0]!.split(",").map((h) => h.trim());
  const bad = header.find((h) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(h));
  if (bad !== undefined)
    throw new Error(`--users: header "${bad}" is not an env var name (e.g. API_USER,API_PASS)`);
  await copyFile(src, join(outDir, "users.csv"));
  return lines.length - 1;
}

/** Seconds until a JWT expires, or undefined when the value isn't a JWT with exp. */
export function jwtSecondsLeft(token: string, now = Date.now()): number | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    return typeof claims.exp === "number" ? Math.round(claims.exp - now / 1000) : undefined;
  } catch {
    return undefined;
  }
}

/** Warn when a fixed JWT in the env will expire before the run ends (loadam can't renew it). */
function warnExpiringTokens(
  env: Record<string, string | undefined>,
  mode: RunMode,
  out: ReturnType<typeof makeOutput>,
): void {
  if (out.json) return;
  const needed = mode === "smoke" ? 30 : LOAD_SECONDS + 30;
  for (const [name, value] of Object.entries(env)) {
    if (!value || !/TOKEN|JWT|KEY/i.test(name)) continue;
    const left = jwtSecondsLeft(value);
    if (left === undefined || left >= needed) continue;
    out.info(
      left <= 0
        ? `  ${name} is a JWT that has already expired. Requests using it will get 401s.`
        : `  ${name} is a JWT that expires in ${left}s, before the run ends. Use a login in loadam.config.json ("auth.login") so loadam can renew it.`,
    );
  }
}

function parseModeFlag(raw: string | undefined): RunMode | null {
  if (!raw) return null;
  if (!VALID_MODES.includes(raw as RunMode)) {
    throw new Error(`Invalid --mode value "${raw}". Expected one of: ${VALID_MODES.join(", ")}.`);
  }
  return raw as RunMode;
}

/**
 * Resolve the directory used as the session-archive root. Sessions live next
 * to the rig output (./loadam-out/sessions/), regardless of where the rig was
 * written, so different rigs from the same workspace share a history.
 */
function getSessionRoot(outDir: string): string {
  // outDir typically ends with /loadam-out/k6 — climb to ./loadam-out
  return resolve(outDir, "..");
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

interface MaybeRunInput {
  mode: RunMode;
  cwd: string;
  out: ReturnType<typeof makeOutput>;
  session: ActiveSession;
  interactive: boolean;
  preflight: boolean;
  clientCert?: ClientCert;
  insecure: boolean;
}

/** Runs k6, with a client key k6 can read: an encrypted PKCS#8 key is re-encrypted for the run. */
async function maybeRunWithSession(
  input: MaybeRunInput,
): Promise<{ mode: RunMode; smokeExit?: number; loadExit?: number } | null> {
  if (input.mode === "skip" || !input.clientCert) return runWithSession(input);
  const env = { ...process.env, ...(await readEnvFile(join(input.cwd, ".env"))) };
  const pass = input.clientCert.keyPassEnv ? env[input.clientCert.keyPassEnv] : undefined;
  const k6Key = await keyForK6(input.clientCert, pass);
  try {
    return await runWithSession({ ...input, k6KeyPath: k6Key.key });
  } finally {
    await k6Key.cleanup();
  }
}

async function runWithSession(
  input: MaybeRunInput & { k6KeyPath?: string },
): Promise<{ mode: RunMode; smokeExit?: number; loadExit?: number } | null> {
  const { mode, cwd, out, session, interactive, preflight, clientCert, insecure } = input;
  if (mode === "skip") return { mode };

  const bin = await findK6Binary();
  if (!bin) {
    out.info("");
    out.info("k6 binary not found on PATH. Skipping run.");
    out.info("Install: https://grafana.com/docs/k6/latest/set-up/install-k6/");
    await session.finalize({
      exitCode: 0,
      thresholds: { passed: [], failed: [] },
      summary: { skipped: "k6 not installed" },
    });
    return { mode: "skip" };
  }

  const result: { mode: RunMode; smokeExit?: number; loadExit?: number } = { mode };
  const allPassed: string[] = [];
  const allFailed: string[] = [];
  const summary: Record<string, number | string> = {};

  // Credentials collected by the prompt (or written by hand) live in
  // <rig>/.env. k6 doesn't read .env itself, so hand them over explicitly.
  const env = envForRun(await readEnvFile(join(cwd, ".env")));
  if (!preflight) env.LOADAM_PREFLIGHT = "0";
  Object.assign(env, clientCertEnv(clientCert, { ...process.env, ...env }));
  if (input.k6KeyPath) env.LOADAM_TLS_KEY = input.k6KeyPath;
  const args = insecure ? ["--insecure-skip-tls-verify"] : [];
  const stdout = out.json ? ("stderr" as const) : ("inherit" as const);
  warnExpiringTokens({ ...process.env, ...env }, mode, out);

  const aborted = async (exit: number | undefined): Promise<boolean> => {
    if (exit !== K6_ABORTED) return false;
    summary.authPreflight = "failed";
    if (!out.json) {
      out.step("");
      out.info(
        "The auth check failed before any load was sent (see the k6 message above). Fix the credentials or client certificate, or pass --no-preflight to skip the check.",
      );
    }
    await session.finalize({
      exitCode: 2,
      thresholds: { passed: allPassed, failed: allFailed },
      summary,
    });
    return true;
  };

  if (mode === "smoke" || mode === "both") {
    if (!out.json) {
      out.step("");
      out.step("Running k6 smoke test...");
    }
    const summaryPath = join(session.dir, "k6-smoke-summary.json");
    result.smokeExit = await runK6({ cwd, script: "smoke.js", summaryPath, env, stdout, args });
    if (await aborted(result.smokeExit)) return result;
    if (await fileExists(summaryPath)) session.registerArtefact("k6-smoke-summary.json");
    const digest = await digestK6Summary(summaryPath);
    if (digest) {
      allPassed.push(...digest.passed.map((t) => `smoke: ${t}`));
      allFailed.push(...digest.failed.map((t) => `smoke: ${t}`));
      if (typeof digest.metrics["http_req_duration.p95"] === "number") {
        summary.smokeP95 = Math.round(digest.metrics["http_req_duration.p95"]);
      }
      if (typeof digest.metrics["http_reqs.count"] === "number") {
        summary.smokeReqs = digest.metrics["http_reqs.count"];
      }
    }
  }
  if (mode === "load" || mode === "both") {
    if (mode === "both" && interactive) {
      const cont = await confirmContinue("Smoke complete. Continue with load test?");
      if (!cont) {
        await session.finalize({
          exitCode: result.smokeExit ?? 0,
          thresholds: { passed: allPassed, failed: allFailed },
          summary,
        });
        return result;
      }
    }
    if (!out.json) {
      out.step("");
      out.step("Running k6 load test...");
    }
    const summaryPath = join(session.dir, "k6-load-summary.json");
    result.loadExit = await runK6({ cwd, script: "load.js", summaryPath, env, stdout, args });
    if (await aborted(result.loadExit)) return result;
    if (await fileExists(summaryPath)) session.registerArtefact("k6-load-summary.json");
    const digest = await digestK6Summary(summaryPath);
    if (digest) {
      allPassed.push(...digest.passed.map((t) => `load: ${t}`));
      allFailed.push(...digest.failed.map((t) => `load: ${t}`));
      if (typeof digest.metrics["http_req_duration.p95"] === "number") {
        summary.loadP95 = Math.round(digest.metrics["http_req_duration.p95"]);
      }
      if (typeof digest.metrics["http_reqs.count"] === "number") {
        summary.loadReqs = digest.metrics["http_reqs.count"];
      }
    }
  }

  const finalExit = result.loadExit ?? result.smokeExit ?? 0;
  await session.finalize({
    exitCode: finalExit,
    thresholds: { passed: allPassed, failed: allFailed },
    summary,
  });
  return result;
}
