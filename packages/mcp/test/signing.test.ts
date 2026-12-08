import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type AuthProfile, fromOpenApi } from "@loadam/core";
import { applyConfig, inferResourceGraph } from "@loadam/graph";
import { type SignableRequest, signHmac, signSigV4 } from "@loadam/test-drift";
import { afterEach, describe, expect, it } from "vitest";
import { compileMcp } from "../src/index.js";
import { emitSignJs } from "../src/sign.js";

type Hmac = Extract<AuthProfile, { kind: "hmac" }>;
type SigV4 = Extract<AuthProfile, { kind: "sigv4" }>;
type SignJs = { signRequest: (req: SignableRequest, opts?: object) => void };
type ClientJs = {
  invokeTool: (tool: object, args: object) => Promise<{ status: number; body: unknown }>;
};

/** Write generated files to a temp dir and import one of them. */
async function load<T>(files: Record<string, string>, entry: string): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "loadam-mcp-sign-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return (await import(pathToFileURL(join(dir, entry)).href)) as T;
}

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

const NOW = new Date("2026-03-01T09:30:15.250Z");
const NONCE = "00112233445566778899aabbccddeeff";
const request = (): SignableRequest => ({
  method: "POST",
  url: "http://api.test:8080/v1/items/a%20b?z=1&a=x%2By&a=2&flag",
  body: '{"name":"ünïcode","qty":2}',
  headers: { "Content-Type": "application/json" },
});

const hmac = (over: Partial<Hmac> = {}): Hmac => ({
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
const sigv4 = (service: string): SigV4 => ({
  id: "sigv4",
  kind: "sigv4",
  region: "eu-west-1",
  service,
  accessKeyIdEnv: "AWS_ACCESS_KEY_ID",
  secretAccessKeyEnv: "AWS_SECRET_ACCESS_KEY",
  sessionTokenEnv: "AWS_SESSION_TOKEN",
});

describe("sign.js agrees with the @loadam/test-drift signers", () => {
  for (const [algorithm, secretEncoding, secret, signatureEncoding] of [
    ["sha256", "utf8", "plain-secret", "hex"],
    ["sha512", "base64", "c2VjcmV0LWJ5dGVz", "base64"],
    ["sha1", "hex", "deadbeef", "hex"],
  ] as const) {
    it(`HMAC-${algorithm}, ${secretEncoding} secret, ${signatureEncoding} signature`, async () => {
      const p = hmac({ algorithm, secretEncoding, signatureEncoding });
      const { signRequest } = await load<SignJs>({ "sign.js": emitSignJs([p]) }, "sign.js");
      process.env.S = secret;
      process.env.K = "key-1";
      const a = request();
      const b = request();
      signRequest(a, { now: NOW, nonce: NONCE });
      signHmac(p, { secret, keyId: "key-1" }, b, { now: NOW, nonce: NONCE });
      expect(a.headers).toEqual(b.headers);
      expect(a.headers["X-Sig"]).toBeTruthy();
    });
  }

  for (const [service, token] of [
    ["execute-api", "session-tok"],
    ["s3", ""],
  ] as const) {
    it(`SigV4 for ${service}${token ? " with a session token" : ""}`, async () => {
      const p = sigv4(service);
      const { signRequest } = await load<SignJs>({ "sign.js": emitSignJs([p]) }, "sign.js");
      process.env.AWS_ACCESS_KEY_ID = "AKIDTEST";
      process.env.AWS_SECRET_ACCESS_KEY = "wJalr/secret";
      if (token) process.env.AWS_SESSION_TOKEN = token;
      else Reflect.deleteProperty(process.env, "AWS_SESSION_TOKEN");
      const a = request();
      const b = request();
      signRequest(a, { now: NOW });
      signSigV4(
        p,
        {
          accessKeyId: "AKIDTEST",
          secretAccessKey: "wJalr/secret",
          sessionToken: token || undefined,
        },
        b,
        { now: NOW },
      );
      expect(a.headers).toEqual(b.headers);
    });
  }

  it("names the env vars it needs when credentials are missing", async () => {
    const { signRequest } = await load<SignJs>({ "sign.js": emitSignJs([hmac()]) }, "sign.js");
    Reflect.deleteProperty(process.env, "S");
    Reflect.deleteProperty(process.env, "K");
    expect(() => signRequest(request())).toThrow("Request signing needs S and K to be set.");
  });
});

// ─── the generated server, end to end ───

function signedSpec() {
  const ir = fromOpenApi({
    openapi: "3.0.3",
    info: { title: "notes", version: "1" },
    paths: {
      "/notes": {
        get: {
          operationId: "listNotes",
          parameters: [{ name: "q", in: "query", schema: { type: "string" } }],
          responses: { 200: { description: "ok" } },
        },
        post: {
          operationId: "createNote",
          requestBody: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { text: { type: "string" } } },
              },
            },
          },
          responses: { 201: { description: "ok" } },
        },
      },
    },
    // biome-ignore lint/suspicious/noExplicitAny: test fixture
  } as any);
  inferResourceGraph(ir);
  return applyConfig(ir, {
    auth: {
      signing: {
        type: "hmac",
        secretEnv: "API_SECRET",
        keyIdEnv: "API_KEY",
        secretEncoding: "base64",
        signatureEncoding: "base64",
        stringToSign: "{timestamp}{method}{path}{body}",
        headers: {
          "X-Api-Key": "{keyId}",
          "X-Timestamp": "{timestamp}",
          "X-Signature": "{signature}",
        },
      },
    },
  });
}

describe("compileMcp — signed requests", () => {
  it("emits sign.js, signs in client.js, and lists the credentials", () => {
    const { files, envVars } = compileMcp(signedSpec(), { includeWrites: true });
    expect(files["sign.js"]).toContain("export function signRequest(req, opts = {})");
    expect(files["client.js"]).toContain("import { signRequest } from './sign.js';");
    expect(files["client.js"]).toContain("signRequest({ method: op.method, url, body, headers });");
    expect(envVars).toEqual(["API_KEY", "API_SECRET"]);
    expect(files[".env.example"]).toContain("API_SECRET=");
    expect(files["README.md"]).toContain("every call is signed with HMAC-SHA256");
    expect(files["README.md"]).not.toContain("doesn't sign");
  });

  it("puts the SigV4 session token in .env.example as optional", () => {
    const ir = fromOpenApi({
      openapi: "3.0.3",
      info: { title: "gw", version: "1" },
      servers: [{ url: "https://a1.execute-api.ap-southeast-2.amazonaws.com/prod" }],
      security: [{ sigv4: [] }],
      paths: {
        "/jobs": { get: { operationId: "listJobs", responses: { 200: { description: "ok" } } } },
      },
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
      // biome-ignore lint/suspicious/noExplicitAny: test fixture
    } as any);
    inferResourceGraph(ir);
    const { files, envVars } = compileMcp(ir);
    expect(envVars).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]);
    expect(files[".env.example"]).toContain("# AWS_SESSION_TOKEN=");
    expect(files["sign.js"]).toContain('"region": "ap-southeast-2"');
  });

  it("leaves servers without signing untouched", () => {
    const ir = signedSpec();
    ir.auth = [];
    const { files } = compileMcp(ir);
    expect(files["sign.js"]).toBeUndefined();
    expect(files["client.js"]).not.toContain("signRequest");
  });

  it("gets past an API that checks the signature on every call", async () => {
    const secret = Buffer.from("mcp-signing-secret").toString("base64");
    const seen: { method: string; status: number }[] = [];
    // The API recomputes the signature over what arrived, with the drift signer.
    const api = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const want: SignableRequest = {
          method: req.method!,
          url: `http://${req.headers.host}${req.url}`,
          body: raw,
          headers: {},
        };
        signHmac(
          signedSpec().auth.find((p): p is Hmac => p.kind === "hmac")!,
          { secret, keyId: "k1" },
          want,
          { now: new Date(Number(req.headers["x-timestamp"]) * 1000) },
        );
        const ok =
          req.headers["x-api-key"] === "k1" &&
          req.headers["x-signature"] === want.headers["X-Signature"];
        seen.push({ method: req.method!, status: ok ? 200 : 401 });
        res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok }));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    const port = (api.address() as AddressInfo).port;
    try {
      const { files, tools } = compileMcp(signedSpec(), {
        includeWrites: true,
        baseUrl: `http://127.0.0.1:${port}`,
      });
      // Vitest sets BASE_URL=/ (Vite's base path); the generated client would use it.
      Reflect.deleteProperty(process.env, "BASE_URL");
      const { invokeTool } = await load<ClientJs>(files, "client.js");
      process.env.API_KEY = "k1";
      process.env.API_SECRET = secret;
      const tool = (name: string) => tools.find((t) => t.name === name)!;

      const list = await invokeTool(tool("listNotes"), { q: "a b&c" });
      const create = await invokeTool(tool("createNote"), { body: { text: "ünïcode" } });
      expect(list.status).toBe(200);
      expect(create.status).toBe(200);

      // A wrong secret is rejected, so the check above is real.
      process.env.API_SECRET = Buffer.from("wrong").toString("base64");
      expect((await invokeTool(tool("listNotes"), {})).status).toBe(401);
      expect(seen.map((s) => s.status)).toEqual([200, 200, 401]);
    } finally {
      api.close();
    }
  });
});
