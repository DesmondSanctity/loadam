import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { envForRun } from "../src/util/k6.js";

const BIN = resolve(__dirname, "../dist/bin.js");
const PETSTORE = resolve(__dirname, "../../../fixtures/specs/petstore.openapi.yaml");

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((res, rej) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", CONSOLA_LEVEL: "3", ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => {
      stdout += c.toString();
    });
    child.stderr.on("data", (c) => {
      stderr += c.toString();
    });
    child.on("error", rej);
    child.on("close", (code) => res({ code: code ?? -1, stdout, stderr }));
  });
}

describe("envForRun", () => {
  it("passes .env values that the shell doesn't already set", () => {
    expect(
      envForRun(
        { API_TOKEN: "from-file", BASE_URL: "http://file", EMPTY: "x" },
        {
          BASE_URL: "http://shell",
          EMPTY: "",
        },
      ),
    ).toEqual({ API_TOKEN: "from-file", EMPTY: "x" });
  });
});

describe("loadam test with a (fake) k6", () => {
  let dir: string;
  let fakeBin: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "loadam-run-env-"));
    fakeBin = join(dir, "bin");
    await mkdir(fakeBin);
    // Stand-in k6: prints to stdout and echoes an env var it should receive.
    const k6 = join(fakeBin, "k6");
    await writeFile(k6, `#!/bin/sh\necho "K6-STDOUT probe=$LOADAM_PROBE"\nexit 0\n`, "utf8");
    await chmod(k6, 0o755);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("hands .env credentials to k6 and keeps --json stdout pure", async () => {
    const out = join(dir, "loadam-out", "k6");
    await mkdir(out, { recursive: true });
    await writeFile(join(out, ".env"), "LOADAM_PROBE=from-dotenv\n", "utf8");

    const r = await run(
      ["test", PETSTORE, "-o", out, "--mode", "smoke", "--json", "--target", "http://127.0.0.1:9"],
      { PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}`, LOADAM_PROBE: "" },
    );

    expect(r.code).toBe(0);
    // stdout is exactly one JSON document — k6 output went to stderr.
    const parsed = JSON.parse(r.stdout) as { run: { mode: string; smokeExit: number } };
    expect(parsed.run).toMatchObject({ mode: "smoke", smokeExit: 0 });
    expect(r.stdout).not.toContain("K6-STDOUT");
    expect(r.stderr).toContain("K6-STDOUT probe=from-dotenv");
  }, 60_000);
});

describe("loadam auth import", () => {
  const curl = `curl -H "Authorization: Bearer sekret-123" https://api.example.com/me`;

  it("redacts secrets in --json output by default", async () => {
    const r = await run(["auth", "import", "--json", curl]);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("sekret-123");
    expect(JSON.parse(r.stdout).profile.kind).toBe("bearer");
  });

  it("prints them with --show-secrets", async () => {
    const r = await run(["auth", "import", "--json", "--show-secrets", curl]);
    expect(r.stdout).toContain("sekret-123");
  });
});
