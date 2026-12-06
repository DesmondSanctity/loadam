import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fromOpenApiFile, parseIR } from "@loadam/core";
import { inferResourceGraph } from "@loadam/graph";
import {
  certFetch,
  compareProbes,
  countBySeverity,
  probeOperations,
  renderMarkdownReport,
  resolveAuth,
} from "@loadam/test-drift";
import type { Command } from "commander";
import { createSession } from "../session/index.js";
import { CONFIG_OPTION_HELP, applyUserConfig } from "../util/config.js";
import { withFriendlyErrors } from "../util/errors.js";
import { makeOutput } from "../util/output.js";
import { resolveTarget } from "../util/target.js";
import { TLS_FLAG_HELP, missingCertWarning, resolveClientCert } from "../util/tls.js";

interface DiffOptions {
  cert?: string;
  key?: string;
  keyPassEnv?: string;
  config?: string;
  target?: string;
  output?: string;
  timeoutMs?: string;
  mutating?: boolean;
  header?: string[];
  pathParam?: string[];
  failOn?: "error" | "warning" | "never";
  json?: boolean;
}

export function registerDiffCommand(program: Command): void {
  program
    .command("diff")
    .description("Probe a live API and report drift against the spec (Markdown).")
    .argument("<spec>", "path to OpenAPI 3.x spec (YAML or JSON)")
    .option("--target <url>", "base URL of the live API (or set LOADAM_TARGET)")
    .option("-o, --output <path>", "write report to this file (otherwise stdout)")
    .option("--timeout-ms <n>", "per-request timeout", "5000")
    .option("--mutating", "also probe mutating ops (DANGEROUS — not for prod)", false)
    .option("-H, --header <kv...>", 'additional headers, repeatable, "Name: value" form')
    .option(
      "--path-param <kv...>",
      'path-param values (override ids discovered from list responses), repeatable, "name=value" form',
    )
    .option("--fail-on <severity>", "exit non-zero when findings of this severity exist", "error")
    .option("--config <path>", CONFIG_OPTION_HELP)
    .option("--cert <pem>", TLS_FLAG_HELP.cert)
    .option("--key <pem>", TLS_FLAG_HELP.key)
    .option("--key-pass-env <var>", TLS_FLAG_HELP.keyPassEnv)
    .option("--json", "emit a single JSON summary on stdout (CI mode)", false)
    .action(withFriendlyErrors(runDiff));
}

export async function runDiff(spec: string, opts: DiffOptions): Promise<void> {
  const out = makeOutput(!!opts.json);
  const target = resolveTarget(opts.target);
  if (!target) {
    throw new Error("--target is required (or set LOADAM_TARGET env var)");
  }
  const specPath = resolve(spec);
  out.start(`Parsing OpenAPI spec: ${specPath}`);
  const specSource = await readFile(specPath, "utf8");
  const ir = await fromOpenApiFile(specPath);
  inferResourceGraph(ir);
  const loaded = await applyUserConfig(ir, specPath, opts.config);
  parseIR(ir);
  const clientCert = await resolveClientCert(opts, loaded);
  const certWarning = missingCertWarning(ir, clientCert);
  if (certWarning) out.warn(certWarning);
  const fetchImpl = clientCert
    ? certFetch({
        cert: clientCert.cert,
        key: clientCert.key,
        passphrase: clientCert.keyPassEnv ? process.env[clientCert.keyPassEnv] : undefined,
      })
    : fetch;

  const headers = parseKvPairs(opts.header ?? [], ":");
  const pathParams = parseKvPairs(opts.pathParam ?? [], "=");
  const timeoutMs = Number.parseInt(opts.timeoutMs ?? "5000", 10);

  // Credentials from the spec's security schemes + env vars (same names the
  // k6 and contract rigs use); explicit -H headers win.
  const auth = await resolveAuth(ir, process.env, target, fetchImpl);
  for (const note of auth.notes) out.info(note);
  if (auth.missing.length > 0) {
    out.info(
      `Auth env vars not set: ${auth.missing.join(", ")} — protected endpoints may return 401.`,
    );
  }

  out.start(`Probing ${ir.operations.length} operations on ${target}…`);
  const { probes, skipped } = await probeOperations(ir, {
    baseUrl: target,
    headers: { ...auth.headers, ...headers },
    query: auth.query,
    pathParams,
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 5000,
    safeOnly: !opts.mutating,
    fetch: fetchImpl,
    sign: auth.sign,
  });

  const findings = compareProbes({ ir, probes });
  const counts = countBySeverity(findings);

  // Archive the run.
  const session = await createSession({
    command: "diff",
    outRoot: resolve("./loadam-out"),
    specPath,
    specSource,
    ir,
    irJson: JSON.stringify(ir, null, 2),
    target: target,
    envVars: [],
    flags: {
      target: target,
      timeoutMs,
      mutating: !!opts.mutating,
      failOn: opts.failOn ?? "error",
      headers: Object.keys(headers),
      pathParams: Object.keys(pathParams),
    },
    slug: `diff-${ir.meta.title ?? "run"}`,
  });

  const report = renderMarkdownReport({
    ir,
    baseUrl: target,
    findings,
    skipped,
  });
  await session.addArtefact("drift.md", report);
  await session.addArtefact(
    "findings.json",
    JSON.stringify({ findings, skipped, counts }, null, 2),
  );

  if (!out.json) {
    if (opts.output) {
      const outFile = resolve(opts.output);
      await writeFile(outFile, report, "utf8");
      out.success(`Wrote drift report to ${outFile}`);
    } else {
      process.stdout.write(report);
    }
    out.info(
      `  ${probes.length} probed  ·  ${skipped.length} skipped  ·  ${counts.error} error  ·  ${counts.warning} warning  ·  ${counts.info} info`,
    );
    out.info(`  Session: ${session.id}`);
  } else if (opts.output) {
    await writeFile(resolve(opts.output), report, "utf8");
  }

  const failOn = opts.failOn ?? "error";
  const failed =
    (failOn === "error" && counts.error > 0) ||
    (failOn === "warning" && counts.error + counts.warning > 0);

  await session.finalize({
    exitCode: failed ? 1 : 0,
    thresholds: { passed: [], failed: [] },
    summary: {
      probed: probes.length,
      skipped: skipped.length,
      findings: findings.length,
      error: counts.error,
      warning: counts.warning,
      info: counts.info,
    },
  });

  out.result({
    command: "diff",
    target: target,
    probed: probes.length,
    skipped: skipped.length,
    findings: findings.length,
    counts,
    reportPath: opts.output ? resolve(opts.output) : null,
    failOn,
    failed,
    sessionId: session.id,
  });

  if (failOn !== "never" && failed) process.exit(1);
}

function parseKvPairs(values: string[], sep: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values) {
    const idx = v.indexOf(sep);
    if (idx <= 0) continue;
    const k = v.slice(0, idx).trim();
    const val = v.slice(idx + 1).trim();
    if (k) out[k] = val;
  }
  return out;
}
