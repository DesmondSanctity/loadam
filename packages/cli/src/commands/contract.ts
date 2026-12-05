import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fromOpenApiFile, parseIR } from "@loadam/core";
import { inferResourceGraph } from "@loadam/graph";
import { compileContract } from "@loadam/test-contract";
import type { Command } from "commander";
import { createSession } from "../session/index.js";
import { CONFIG_OPTION_HELP, applyUserConfig } from "../util/config.js";
import { UsageError, withFriendlyErrors } from "../util/errors.js";
import { makeOutput } from "../util/output.js";
import { checkPython, readJunit, runPytest } from "../util/pytest.js";
import { resolveTarget } from "../util/target.js";
import {
  TLS_FLAG_HELP,
  clientCertEnv,
  missingCertWarning,
  resolveClientCert,
} from "../util/tls.js";

interface ContractOptions {
  config?: string;
  output: string;
  target?: string;
  examples?: string;
  json?: boolean;
  run?: boolean;
  python?: string;
  cert?: string;
  key?: string;
  keyPassEnv?: string;
}

export function registerContractCommand(program: Command): void {
  program
    .command("contract")
    .description("Compile an OpenAPI spec into a Schemathesis property-based contract suite.")
    .argument("<spec>", "path to OpenAPI 3.x spec (YAML or JSON)")
    .option(
      "-o, --output <dir>",
      "output directory for the generated suite",
      "./loadam-out/contract",
    )
    .option("--target <url>", "override base URL written to conftest.py")
    .option("--examples <n>", "Hypothesis examples per operation", "25")
    .option("--run", "run the suite with pytest after generating and save the results", false)
    .option("--python <path>", "Python to run the suite with (default: $LOADAM_PYTHON or python3)")
    .option("--config <path>", CONFIG_OPTION_HELP)
    .option("--cert <pem>", TLS_FLAG_HELP.cert)
    .option("--key <pem>", `${TLS_FLAG_HELP.key} (unencrypted)`)
    .option("--json", "emit a single JSON summary on stdout (CI mode)", false)
    .action(withFriendlyErrors(runContract));
}

export async function runContract(spec: string, opts: ContractOptions): Promise<void> {
  const out = makeOutput(!!opts.json);
  const specPath = resolve(spec);
  out.start(`Parsing OpenAPI spec: ${specPath}`);

  const ir = await fromOpenApiFile(specPath);
  inferResourceGraph(ir);
  const loaded = await applyUserConfig(ir, specPath, opts.config);
  parseIR(ir);
  const clientCert = await resolveClientCert(opts, loaded);
  if (clientCert?.keyPassEnv)
    throw new UsageError(
      "contract: Python's requests can't open an encrypted key. Decrypt it first (openssl pkey -in key.pem -out plain.pem) and pass that with --key.",
    );
  const certWarning = missingCertWarning(ir, clientCert);
  if (certWarning) out.warn(certWarning);

  const specSource = await readFile(specPath, "utf8");
  const examples = Number.parseInt(opts.examples ?? "25", 10);
  const target = resolveTarget(opts.target);
  const result = compileContract(ir, specSource, {
    baseUrl: target,
    examples: Number.isFinite(examples) ? examples : 25,
  });

  const outDir = resolve(opts.output);
  await mkdir(outDir, { recursive: true });
  for (const [rel, contents] of Object.entries(result.files)) {
    const full = resolve(outDir, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, contents, "utf8");
  }

  const fileCount = Object.keys(result.files).length;
  out.success(`Wrote ${fileCount} files to ${outDir}`);
  out.info(`  ${ir.operations.length} operations to fuzz`);

  const session = await createSession({
    command: "contract",
    outRoot: resolve(outDir, ".."),
    specPath,
    specSource,
    ir,
    irJson: JSON.stringify(ir, null, 2),
    target: target ?? null,
    envVars: result.envVars ?? [],
    flags: {
      target: target ?? null,
      examples,
      run: !!opts.run,
    },
    slug: `contract-${ir.meta.title ?? "run"}`,
  });
  const summary: Record<string, number | string> = {
    files: fileCount,
    operations: ir.operations.length,
  };

  // Optionally run the suite so its results land in the session (and report).
  let exitCode = 0;
  let ran: { tests: number; passed: number; failed: number; skipped: number } | undefined;
  if (opts.run) {
    const py = await checkPython(opts.python);
    if (!py.ok) {
      out.info("");
      out.info(`Can't run the contract suite: ${py.detail}. Skipping run.`);
      out.info(`Install: ${py.python} -m pip install -e ${opts.output}  (or pass --python)`);
      summary.skipped = py.detail;
    } else {
      if (!out.json) {
        out.step("");
        out.step(`Running contract suite (schemathesis ${py.detail})...`);
      }
      const junitPath = join(session.dir, "contract-junit.xml");
      const code = await runPytest({
        python: py.python,
        cwd: outDir,
        junitPath,
        env: {
          ...(target ? { BASE_URL: target } : {}),
          ...clientCertEnv(clientCert, process.env),
        },
        stdout: out.json ? "stderr" : "inherit",
      });
      const results = await readJunit(junitPath);
      if (results) {
        session.registerArtefact("contract-junit.xml");
        await session.addArtefact(
          "contract-failures.json",
          JSON.stringify(results.failures, null, 2),
        );
        ran = {
          tests: results.tests,
          passed: results.passed,
          failed: results.failed,
          skipped: results.skipped,
        };
        Object.assign(summary, ran);
      }
      // pytest: 0 all passed, 1 failures; anything else is a broken run.
      exitCode = code;
      if (code !== 0 && code !== 1)
        out.info(`pytest exited with code ${code}; the suite did not run cleanly.`);
    }
  }

  await session.finalize({
    exitCode,
    thresholds: { passed: [], failed: [] },
    summary,
  });

  if (!out.json) {
    out.info(`  Session: ${session.id}`);
    if (ran) {
      out.step("");
      out.step(
        `Contract tests: ${ran.passed} passed · ${ran.failed} failed${ran.skipped ? ` · ${ran.skipped} skipped` : ""}`,
      );
      out.step("  loadam report latest --open   # failures with repro details");
    } else if (!opts.run) {
      out.step("");
      out.step("Next steps:");
      out.step(`  cd ${opts.output}`);
      out.step("  python -m venv .venv && source .venv/bin/activate");
      out.step("  pip install -e .");
      out.step("  pytest");
      out.step("Or let loadam run it and archive the results: loadam contract <spec> --run");
    }
  }

  out.result({
    command: "contract",
    outputDir: outDir,
    files: fileCount,
    operations: ir.operations.length,
    envVars: result.envVars,
    sessionId: session.id,
    ...(ran ? { results: ran } : {}),
  });
  if (exitCode !== 0) process.exitCode = 1;
}
