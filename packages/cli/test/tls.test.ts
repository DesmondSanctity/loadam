import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UsageError } from "../src/util/errors.js";
import { clientCertEnv, resolveClientCert } from "../src/util/tls.js";

// Only the PEM markers are checked, so the bodies are placeholders.
const CERT = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";
const KEY = "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n"; // ggignore: placeholder, not a key

async function files() {
  const dir = await mkdtemp(join(tmpdir(), "loadam-tls-"));
  const p = (n: string) => join(dir, n);
  await writeFile(p("client.pem"), CERT);
  await writeFile(p("client.key"), KEY);
  await writeFile(p("notes.txt"), "not a certificate");
  return { dir, p };
}

describe("resolveClientCert", () => {
  it("returns nothing when no certificate is configured", async () => {
    expect(await resolveClientCert({}, null)).toBeUndefined();
  });

  it("takes flags, with absolute paths", async () => {
    const { p } = await files();
    const c = await resolveClientCert({ cert: p("client.pem"), key: p("client.key") }, null);
    expect(c).toEqual({ cert: p("client.pem"), key: p("client.key"), keyPassEnv: undefined });
    expect(clientCertEnv(c, {})).toEqual({
      LOADAM_TLS_CERT: p("client.pem"),
      LOADAM_TLS_KEY: p("client.key"),
    });
  });

  it("resolves config paths against the config file", async () => {
    const { dir, p } = await files();
    const loaded = {
      path: join(dir, "loadam.config.json"),
      config: { tls: { cert: "client.pem", key: "client.key", keyPassEnv: "PASS" } },
    };
    const c = await resolveClientCert({}, loaded);
    expect(c?.cert).toBe(p("client.pem"));
    expect(clientCertEnv(c, { PASS: "s3cret" }).LOADAM_TLS_KEY_PASS).toBe("s3cret");
  });

  it("stops with a usage error (exit 2) for half a pair or a file that isn't PEM", async () => {
    const { p } = await files();
    const fails = (flags: Parameters<typeof resolveClientCert>[0]) =>
      expect(resolveClientCert(flags, null)).rejects.toThrow(UsageError);
    await fails({ cert: p("client.pem") });
    await fails({ cert: p("notes.txt"), key: p("client.key") });
    await fails({ cert: p("client.pem"), key: p("client.pem") });
    await fails({ cert: p("missing.pem"), key: p("client.key") });
    await fails({ keyPassEnv: "PASS" });
    await expect(
      resolveClientCert({ cert: p("notes.txt"), key: p("client.key") }, null),
    ).rejects.toThrow(/doesn't hold a certificate in PEM format/);
    expect(new UsageError("x").exitCode).toBe(2);
  });
});
