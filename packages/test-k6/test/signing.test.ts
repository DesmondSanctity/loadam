import { createHash, createHmac } from "node:crypto";
import { type AuthProfile, fromOpenApi } from "@loadam/core";
import { applyConfig, inferResourceGraph } from "@loadam/graph";
import { type SignableRequest, signHmac, signSigV4 } from "@loadam/test-drift";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SIGN_RUNTIME, compileK6 } from "../src/index.js";

type Hmac = Extract<AuthProfile, { kind: "hmac" }>;
type SigV4 = Extract<AuthProfile, { kind: "sigv4" }>;

// ─── the k6 signers, run in Node with k6/crypto shimmed over node:crypto ───

const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const NONCE = "00112233445566778899aabbccddeeff";
const k6crypto = {
  sha256: (d: string, enc: "hex" | "base64") => createHash("sha256").update(d).digest(enc),
  hmac: (alg: string, key: string | ArrayBuffer, data: string, enc: string) => {
    const h = createHmac(alg, typeof key === "string" ? key : Buffer.from(key)).update(data);
    return enc === "binary" ? ab(h.digest()) : h.digest(enc as "hex" | "base64");
  },
  randomBytes: () => ab(Buffer.from(NONCE, "hex")),
};
const k6encoding = { b64decode: (s: string) => ab(Buffer.from(s, "base64")) };
const k6 = new Function(
  "crypto",
  "encoding",
  `${SIGN_RUNTIME}\nreturn { __hmacSign, __sigv4Sign };`,
)(k6crypto, k6encoding) as {
  __hmacSign: (req: SignableRequest, cfg: object, secret: string, keyId: string) => void;
  __sigv4Sign: (
    req: SignableRequest,
    region: string,
    service: string,
    ak: string,
    sk: string,
    token: string,
  ) => void;
};

const NOW = new Date("2026-03-01T09:30:15.250Z");
afterEach(() => vi.useRealTimers());

const request = (over: Partial<SignableRequest> = {}): SignableRequest => ({
  method: "POST",
  url: "http://api.test:8080/v1/items/a%20b?z=1&a=x%2By&a=2&flag",
  body: '{"name":"ünïcode","qty":2}',
  headers: { "Content-Type": "application/json" },
  ...over,
});

function both(signK6: (r: SignableRequest) => void, signNode: (r: SignableRequest) => void) {
  vi.useFakeTimers({ now: NOW });
  const a = request();
  const b = request();
  signK6(a);
  signNode(b);
  return { k6: a.headers, node: b.headers };
}

describe("the k6 and Node signers agree", () => {
  const hmac = (over: Partial<Hmac>): Hmac => ({
    id: "signing",
    kind: "hmac",
    secretEnv: "S",
    keyIdEnv: "K",
    algorithm: "sha256",
    secretEncoding: "utf8",
    signatureEncoding: "hex",
    stringToSign:
      "{method}\n{path}\n{pathOnly}\n{query}\n{host}\n{timestamp}\n{timestampMs}\n{date}\n{nonce}\n{keyId}\n{bodySha256}\n{bodySha256Base64}\n{body}",
    headers: {
      "X-Key": "{keyId}",
      "X-Ts": "{timestamp}",
      "X-Nonce": "{nonce}",
      "X-Sig": "{signature}",
    },
    ...over,
  });

  for (const [secretEncoding, secret] of [
    ["utf8", "plain-secret"], // ggignore: test value, not a real secret
    ["base64", Buffer.from("raw\u0000bytes").toString("base64")], // ggignore: test value, not a real secret
    ["hex", "00ff10ab"], // ggignore: test value, not a real secret
  ] as const) {
    for (const [algorithm, signatureEncoding] of [
      ["sha256", "hex"],
      ["sha512", "base64"],
      ["sha1", "hex"],
    ] as const) {
      it(`HMAC-${algorithm}, ${secretEncoding} secret, ${signatureEncoding} signature`, () => {
        const p = hmac({ algorithm, secretEncoding, signatureEncoding });
        const cfg = {
          algorithm: p.algorithm,
          secretEncoding: p.secretEncoding,
          signatureEncoding: p.signatureEncoding,
          stringToSign: p.stringToSign,
          headers: p.headers,
        };
        const out = both(
          (r) => k6.__hmacSign(r, cfg, secret, "key-1"),
          (r) => signHmac(p, { secret, keyId: "key-1" }, r, { now: NOW, nonce: NONCE }),
        );
        expect(out.k6).toEqual(out.node);
        expect(out.k6["X-Sig"]).toBeTruthy();
      });
    }
  }

  const sigv4 = (service: string): SigV4 => ({
    id: "sigv4",
    kind: "sigv4",
    region: "eu-west-1",
    service,
    accessKeyIdEnv: "A",
    secretAccessKeyEnv: "B",
    sessionTokenEnv: "C",
  });
  const creds = { accessKeyId: "AKIDTEST", secretAccessKey: "secret/key+1" }; // ggignore: fake test credentials

  for (const [service, token] of [
    ["execute-api", ""],
    ["execute-api", "session-tok"],
    ["s3", "session-tok"],
  ] as const) {
    it(`SigV4 for ${service}${token ? " with a session token" : ""}`, () => {
      const out = both(
        (r) =>
          k6.__sigv4Sign(r, "eu-west-1", service, creds.accessKeyId, creds.secretAccessKey, token),
        (r) =>
          signSigV4(sigv4(service), { ...creds, sessionToken: token || undefined }, r, {
            now: NOW,
          }),
      );
      expect(out.k6).toEqual(out.node);
      expect(out.k6.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDTEST\/20260301\//);
    });
  }

  it("signs a body that isn't a string as empty (requests with no body)", () => {
    vi.useFakeTimers({ now: NOW });
    const a = request({ body: { file: "x" } as unknown as string });
    const b = request({ body: "" });
    k6.__sigv4Sign(a, "eu-west-1", "execute-api", "A", "B", "");
    signSigV4(sigv4("execute-api"), { accessKeyId: "A", secretAccessKey: "B" }, b, { now: NOW });
    expect(a.headers).toEqual(b.headers);
  });
});

// ─── the generated rig ───

// biome-ignore lint/suspicious/noExplicitAny: test fixture
function signedIr(extra: any = {}) {
  const ir = fromOpenApi({
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    paths: {
      "/notes": {
        get: { operationId: "listNotes", responses: { 200: { description: "ok" } } },
        post: {
          operationId: "createNote",
          requestBody: {
            content: {
              "application/x-www-form-urlencoded": {
                schema: { type: "object", properties: { text: { type: "string" } } },
              },
            },
          },
          responses: { 201: { description: "ok" } },
        },
      },
    },
    ...extra,
    // biome-ignore lint/suspicious/noExplicitAny: test fixture
  } as any);
  inferResourceGraph(ir);
  return ir;
}

describe("compileK6 — signed requests", () => {
  const hmacConfig = {
    auth: {
      signing: {
        type: "hmac" as const,
        secretEnv: "API_SECRET",
        keyIdEnv: "API_KEY",
        stringToSign: "{timestamp}{method}{path}{body}",
        headers: { "X-Key": "{keyId}", "X-Signature": "{signature}" },
      },
    },
  };

  it("signs every request after it is built, and the preflight probe", () => {
    const ir = applyConfig(signedIr(), hmacConfig);
    const { files, auth } = compileK6(ir);
    expect(auth.signing).toBe(true);
    expect(auth.envVars).toEqual(["API_KEY", "API_SECRET"]);
    const config = files["config.js"]!;
    expect(config).toContain("import crypto from 'k6/crypto';");
    expect(config).toContain("export function signRequest(a, req)");
    expect(config).toContain(
      `sign: function (req) { __hmacSign(req, {"algorithm":"sha256","secretEncoding":"utf8","signatureEncoding":"hex","stringToSign":"{timestamp}{method}{path}{body}","headers":{"X-Key":"{keyId}","X-Signature":"{signature}"}}, __env("API_SECRET"), __env("API_KEY")); },`,
    );
    const flow = files["flow.js"]!;
    expect(flow).toContain("checkLogins, renewAuth, signRequest } from './config.js'");
    expect(flow).toContain(`const __r = signRequest(__a, { method: "POST", url: buildUrl("/notes"`);
    expect(flow).toContain(
      "return http.request(__r.method, __r.url, __r.body, { headers: __r.headers",
    );
    // The form is encoded by loadam, so the signed bytes are the sent bytes.
    expect(flow).toContain("body: __formText(__form(");
    expect(flow).toContain("function __formText(fields)");
    expect(flow).toContain("const r = signRequest(a, { method: 'GET'");
    expect(flow).toContain("the signature was rejected");
  });

  it("maps an API Gateway spec to SigV4 with the standard AWS env vars", () => {
    const ir = signedIr({
      servers: [{ url: "https://a1.execute-api.ap-southeast-2.amazonaws.com/prod" }],
      security: [{ sigv4: [] }],
      components: {
        securitySchemes: {
          sigv4: {
            type: "apiKey",
            in: "header",
            name: "Authorization",
            "x-amazon-apigateway-authtype": "awsSigv4",
          },
        },
      },
    });
    const { files, auth } = compileK6(ir);
    expect(auth.envVars).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]);
    expect(auth.optionalEnvVars).toEqual(["AWS_SESSION_TOKEN"]);
    expect(files["config.js"]).toContain(
      `__sigv4Sign(req, "ap-southeast-2", "execute-api", __env("AWS_ACCESS_KEY_ID"), __env("AWS_SECRET_ACCESS_KEY"), __env("AWS_SESSION_TOKEN"));`,
    );
    expect(files[".env.example"]).toContain("# AWS_SESSION_TOKEN=");
  });

  it("adds a global signer to operations that declare other schemes", () => {
    const ir = applyConfig(
      signedIr({
        security: [{ key: [] }],
        components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-Api" } } },
      }),
      hmacConfig,
    );
    const { auth } = compileK6(ir);
    const op = ir.operations.find((o) => o.id === "listNotes")!;
    expect(auth.setsFor(op)).toEqual([["key", "signing"]]);
  });

  it("writes multipart bodies itself when signing, so the signed bytes are the sent bytes", () => {
    const ir = applyConfig(
      signedIr({
        paths: {
          "/files": {
            post: {
              operationId: "upload",
              requestBody: {
                content: {
                  "multipart/form-data": {
                    schema: {
                      type: "object",
                      properties: {
                        note: { type: "string" },
                        file: { type: "string", format: "binary" },
                      },
                    },
                  },
                },
              },
              responses: { 201: { description: "ok" } },
            },
          },
        },
      }),
      hmacConfig,
    );
    const flow = compileK6(ir).files["flow.js"]!;
    expect(flow).toContain('body: __multipartText(withRefs("upload"');
    expect(flow).toContain(', ["file"])');
    expect(flow).toContain("'Content-Type': 'multipart/form-data; boundary=' + __BOUNDARY");
    expect(flow).toContain("function __multipartText(body, fileFields)");
    expect(flow).not.toContain("__multipart(withRefs");

    // The helper, run as k6 would run it: a well-formed body with the file part.
    const fn = new Function(
      "http",
      `${flow.match(/\/\/ Form bodies[\s\S]*?\n}\n/)![0]}
${flow.match(/const __BOUNDARY[\s\S]*?\n}\n/)![0]}
return { __multipartText, __BOUNDARY };`,
    )({}) as { __multipartText: (b: object, f: string[]) => string; __BOUNDARY: string };
    const B = fn.__BOUNDARY;
    expect(fn.__multipartText({ note: 'say "hi"', file: "ignored" }, ["file"])).toBe(
      `--${B}\r\nContent-Disposition: form-data; name="note"\r\n\r\nsay "hi"\r\n` +
        `--${B}\r\nContent-Disposition: form-data; name="file"; filename="upload.bin"\r\nContent-Type: application/octet-stream\r\n\r\nloadam test bytes\r\n` +
        `--${B}--\r\n`,
    );
  });

  it("leaves unsigned multipart to k6", () => {
    const flow = compileK6(
      signedIr({
        paths: {
          "/files": {
            post: {
              operationId: "upload",
              requestBody: {
                content: {
                  "multipart/form-data": {
                    schema: {
                      type: "object",
                      properties: { file: { type: "string", format: "binary" } },
                    },
                  },
                },
              },
              responses: { 201: { description: "ok" } },
            },
          },
        },
      }),
    ).files["flow.js"]!;
    expect(flow).toContain("__multipart(withRefs");
    expect(flow).not.toContain("__multipartText");
  });

  it("leaves rigs without signing untouched", () => {
    const { files, auth } = compileK6(signedIr());
    expect(auth.signing).toBe(false);
    for (const f of Object.values(files)) {
      expect(f).not.toContain("signRequest");
      expect(f).not.toContain("k6/crypto");
      expect(f).not.toContain("__formText");
    }
  });
});
