import { createHash, createHmac, randomBytes } from "node:crypto";
import type { AuthProfile } from "@loadam/core";

/** A request about to be sent. Signing adds to `headers`. */
export interface SignableRequest {
  method: string;
  url: string;
  body?: string;
  headers: Record<string, string>;
}

type Hmac = Extract<AuthProfile, { kind: "hmac" }>;
type SigV4 = Extract<AuthProfile, { kind: "sigv4" }>;

/** A fixed time and nonce, for tests. */
export interface SignOptions {
  now?: Date;
  nonce?: string;
}

const sha256 = (s: string | Buffer, enc: "hex" | "base64" = "hex") =>
  createHash("sha256").update(s).digest(enc);

/** The values an HMAC template can use, for one request. */
export function signingValues(
  req: SignableRequest,
  keyId: string | undefined,
  opts: SignOptions = {},
): Record<string, string> {
  const u = new URL(req.url);
  const now = opts.now ?? new Date();
  const body = req.body ?? "";
  return {
    method: req.method.toUpperCase(),
    path: u.pathname + u.search,
    pathOnly: u.pathname,
    query: u.search.replace(/^\?/, ""),
    host: u.host,
    body,
    bodySha256: sha256(body),
    bodySha256Base64: sha256(body, "base64"),
    timestamp: String(Math.floor(now.getTime() / 1000)),
    timestampMs: String(now.getTime()),
    date: now.toISOString(),
    nonce: opts.nonce ?? randomBytes(16).toString("hex"),
    keyId: keyId ?? "",
  };
}

/** Fill `{name}` placeholders. Unknown names were rejected when the config was read. */
export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{([^{}]*)\}/g, (m, k: string) => values[k] ?? m);
}

/** Sign with an API's own HMAC recipe: adds the profile's headers to the request. */
export function signHmac(
  p: Hmac,
  creds: { secret: string; keyId?: string },
  req: SignableRequest,
  opts: SignOptions = {},
): void {
  const values = signingValues(req, creds.keyId, opts);
  const key =
    p.secretEncoding === "utf8"
      ? Buffer.from(creds.secret)
      : Buffer.from(creds.secret, p.secretEncoding);
  const signature = createHmac(p.algorithm, key)
    .update(fillTemplate(p.stringToSign, values))
    .digest(p.signatureEncoding);
  for (const [name, template] of Object.entries(p.headers))
    req.headers[name] = fillTemplate(template, { ...values, signature });
}

/** RFC 3986 percent-encoding, as SigV4 wants it. */
function rfc3986(s: string): string {
  return encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

/** AWS Signature Version 4: adds Authorization, X-Amz-Date (and the session token). */
export function signSigV4(
  p: SigV4,
  creds: { accessKeyId: string; secretAccessKey: string; sessionToken?: string },
  req: SignableRequest,
  opts: SignOptions = {},
): void {
  const u = new URL(req.url);
  const now = opts.now ?? new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const body = req.body ?? "";
  const payloadHash = sha256(body);

  req.headers["X-Amz-Date"] = amzDate;
  if (creds.sessionToken) req.headers["X-Amz-Security-Token"] = creds.sessionToken;
  if (p.service === "s3") req.headers["X-Amz-Content-Sha256"] = payloadHash;

  // The path is already percent-encoded once; every service but S3 wants it encoded again.
  const path = u.pathname || "/";
  const canonicalPath =
    p.service === "s3"
      ? path
      : path
          .split("/")
          .map((seg) => rfc3986(seg))
          .join("/");
  const canonicalQuery = u.search
    .replace(/^\?/, "")
    .split("&")
    .filter((x) => x !== "")
    .map((pair) => {
      const i = pair.indexOf("=");
      const k = i < 0 ? pair : pair.slice(0, i);
      const v = i < 0 ? "" : pair.slice(i + 1);
      return [rfc3986(decode(k)), rfc3986(decode(v))] as const;
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  // Host, the x-amz-* headers, and Content-Type when there is one.
  const signed = new Map<string, string>([["host", u.host]]);
  for (const [name, value] of Object.entries(req.headers)) {
    const n = name.toLowerCase();
    if (n.startsWith("x-amz-") || n === "content-type")
      signed.set(n, String(value).trim().replace(/\s+/g, " "));
  }
  const names = [...signed.keys()].sort();
  const signedHeaders = names.join(";");
  const canonicalRequest = [
    req.method.toUpperCase(),
    canonicalPath,
    canonicalQuery,
    names.map((n) => `${n}:${signed.get(n)}\n`).join(""),
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${day}/${p.region}/${p.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const hmac = (key: string | Buffer, data: string) =>
    createHmac("sha256", key).update(data).digest();
  let key = hmac(`AWS4${creds.secretAccessKey}`, day);
  for (const part of [p.region, p.service, "aws4_request"]) key = hmac(key, part);
  const signature = createHmac("sha256", key).update(stringToSign).digest("hex");
  req.headers.Authorization = `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/**
 * A signer for a profile, reading its credentials from `env`. Undefined when
 * the profile doesn't sign; `missing` lists env vars that aren't set.
 */
export function signerFor(
  p: AuthProfile,
  env: Record<string, string | undefined>,
): { sign?: (req: SignableRequest) => void; missing: string[] } {
  if (p.kind === "hmac") {
    const secret = env[p.secretEnv];
    const keyId = p.keyIdEnv ? env[p.keyIdEnv] : undefined;
    const missing = [
      ...(secret ? [] : [p.secretEnv]),
      ...(p.keyIdEnv && !keyId ? [p.keyIdEnv] : []),
    ];
    if (missing.length) return { missing };
    return { sign: (req) => signHmac(p, { secret: secret!, keyId }, req), missing };
  }
  if (p.kind === "sigv4") {
    const accessKeyId = env[p.accessKeyIdEnv];
    const secretAccessKey = env[p.secretAccessKeyEnv];
    const missing = [
      ...(accessKeyId ? [] : [p.accessKeyIdEnv]),
      ...(secretAccessKey ? [] : [p.secretAccessKeyEnv]),
    ];
    if (missing.length) return { missing };
    const sessionToken = env[p.sessionTokenEnv] || undefined;
    return {
      sign: (req) =>
        signSigV4(
          p,
          { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey!, sessionToken },
          req,
        ),
      missing,
    };
  }
  return { missing: [] };
}
