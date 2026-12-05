import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { IR } from "@loadam/core";
import type { LoadedConfig } from "./config.js";
import { UsageError } from "./errors.js";

/** `--cert`, `--key`, `--key-pass-env`, shared by test, contract and diff. */
export interface TlsFlags {
  cert?: string;
  key?: string;
  keyPassEnv?: string;
}

/** A client certificate for mutual TLS: absolute paths, checked to hold PEM. */
export interface ClientCert {
  cert: string;
  key: string;
  /** Env var holding the key's passphrase, when the key is encrypted. */
  keyPassEnv?: string;
}

export const TLS_FLAG_HELP = {
  cert: "client certificate (PEM) for APIs that require mutual TLS",
  key: "private key (PEM) for --cert",
  keyPassEnv: "env var holding the passphrase of an encrypted --key",
};

/**
 * The client certificate from flags, else from `tls` in loadam.config.json
 * (paths relative to the config file). Undefined when there is none.
 * Throws a UsageError (exit 2) when only half is given or a file isn't PEM.
 */
export async function resolveClientCert(
  flags: TlsFlags,
  loaded: LoadedConfig | null,
): Promise<ClientCert | undefined> {
  const fromFlags = flags.cert !== undefined || flags.key !== undefined;
  const cfg = loaded?.config.tls;
  if (cfg !== undefined && (typeof cfg !== "object" || cfg === null || Array.isArray(cfg)))
    throw new UsageError(`${loaded!.path}: tls: expected an object`);
  const base = loaded ? dirname(loaded.path) : process.cwd();
  const cert = fromFlags ? flags.cert : cfg?.cert;
  const key = fromFlags ? flags.key : cfg?.key;
  const keyPassEnv = flags.keyPassEnv ?? cfg?.keyPassEnv;
  const where = fromFlags ? "--cert/--key" : `${loaded?.path}: tls`;
  if (cert === undefined && key === undefined) {
    if (keyPassEnv !== undefined)
      throw new UsageError("--key-pass-env: give the certificate and key too (--cert, --key)");
    return undefined;
  }
  if (!cert || !key) throw new UsageError(`${where}: give both a certificate and its private key`);
  const out: ClientCert = {
    cert: fromFlags ? resolve(cert) : resolve(base, cert),
    key: fromFlags ? resolve(key) : resolve(base, key),
    keyPassEnv,
  };
  await checkPem(out.cert, /-----BEGIN CERTIFICATE-----/, "a certificate");
  await checkPem(out.key, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key");
  if (keyPassEnv !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyPassEnv))
    throw new UsageError(`--key-pass-env: "${keyPassEnv}" is not an env var name`);
  return out;
}

async function checkPem(path: string, marker: RegExp, what: string): Promise<void> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new UsageError(`Cannot read ${path}`);
  }
  if (!marker.test(text))
    throw new UsageError(`${path} doesn't hold ${what} in PEM format (-----BEGIN …-----)`);
}

/** Env vars the k6 rig reads its client certificate from. */
export function clientCertEnv(
  c: ClientCert | undefined,
  env: Record<string, string | undefined>,
): Record<string, string> {
  if (!c) return {};
  const out: Record<string, string> = { LOADAM_TLS_CERT: c.cert, LOADAM_TLS_KEY: c.key };
  const pass = c.keyPassEnv ? env[c.keyPassEnv] : undefined;
  if (pass) out.LOADAM_TLS_KEY_PASS = pass;
  return out;
}

/** A warning when the spec asks for a client certificate and none was given. */
export function missingCertWarning(ir: IR, c: ClientCert | undefined): string | undefined {
  if (c) return undefined;
  const p = ir.auth.find((a) => a.kind === "mtls");
  return p
    ? `The spec requires a client certificate ("${p.id}", mutual TLS). Pass --cert and --key, or set "tls" in loadam.config.json.`
    : undefined;
}
