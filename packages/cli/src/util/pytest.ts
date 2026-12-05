import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

/** What the generated contract suite needs importable. */
const PROBE =
  "import schemathesis, pytest, dotenv; from importlib.metadata import version; print(version('schemathesis'))";

export interface PythonCheck {
  python: string;
  ok: boolean;
  /** Schemathesis version when ok; the reason when not. */
  detail: string;
}

/**
 * Check that `python` can run the contract suite: Schemathesis 4, pytest and
 * python-dotenv importable. Defaults to LOADAM_PYTHON, then `python3`.
 */
export async function checkPython(python?: string): Promise<PythonCheck> {
  const py = python ?? process.env.LOADAM_PYTHON ?? "python3";
  const r = await capture(py, ["-c", PROBE]);
  const version = r.stdout.trim().split("\n").pop() ?? "";
  if (r.code !== 0)
    return {
      python: py,
      ok: false,
      detail:
        r.code === -1
          ? `${py} not found`
          : "schemathesis, pytest or python-dotenv is not importable",
    };
  if (!/^4\./.test(version))
    return { python: py, ok: false, detail: `schemathesis ${version} found, 4.x needed` };
  return { python: py, ok: true, detail: version };
}

/**
 * Run pytest in the suite directory, writing JUnit XML to `junitPath`.
 * Output streams to our stderr (or stdout when `stdout` is "inherit").
 * Resolves with pytest's exit code: 0 all passed, 1 some failed, other = broken run.
 */
export function runPytest(opts: {
  python: string;
  cwd: string;
  junitPath: string;
  env?: Record<string, string>;
  stdout?: "inherit" | "stderr";
}): Promise<number> {
  return new Promise((done, reject) => {
    const child = spawn(
      opts.python,
      ["-m", "pytest", "-q", "-p", "no:cacheprovider", `--junit-xml=${opts.junitPath}`],
      {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env },
        stdio: ["ignore", opts.stdout === "stderr" ? 2 : "inherit", "inherit"],
      },
    );
    child.on("error", reject);
    child.on("close", (code) => done(code ?? 1));
  });
}

export interface ContractFailure {
  test: string;
  message?: string;
}

export interface ContractResults {
  tests: number;
  passed: number;
  failed: number;
  skipped: number;
  failures: ContractFailure[];
}

const MAX_MESSAGE = 4000;

/** Parse pytest's JUnit XML into counts and one entry per failing test. */
export function parseJunit(xml: string): ContractResults {
  const results: ContractResults = { tests: 0, passed: 0, failed: 0, skipped: 0, failures: [] };
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = m[1] ?? "";
    const body = m[3] ?? "";
    results.tests++;
    const name = unescapeXml(attr(attrs, "name") ?? "?");
    const fail = body.match(/<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/);
    if (fail) {
      results.failed++;
      const text =
        unescapeXml((fail[3] ?? "").trim()) || unescapeXml(attr(fail[2] ?? "", "message") ?? "");
      results.failures.push({
        test: name,
        message: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}\n…` : text || undefined,
      });
    } else if (/<skipped\b/.test(body)) {
      results.skipped++;
    } else {
      results.passed++;
    }
  }
  return results;
}

export async function readJunit(path: string): Promise<ContractResults | null> {
  try {
    return parseJunit(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

function attr(attrs: string, name: string): string | undefined {
  return attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}

function unescapeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function capture(cmd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((done) => {
    let stdout = "";
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.on("error", () => done({ code: -1, stdout }));
    child.on("close", (code) => done({ code: code ?? 1, stdout }));
  });
}
