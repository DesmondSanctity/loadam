import { fromOpenApi } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { ConfigError, type SigningConfig, applyConfig } from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: test fixture
function ir(schemes: any = {}, security: any = undefined, servers: any = undefined) {
  return fromOpenApi({
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    ...(security ? { security } : {}),
    ...(servers ? { servers } : {}),
    paths: {
      "/notes": { get: { operationId: "listNotes", responses: { 200: { description: "ok" } } } },
    },
    components: { securitySchemes: schemes },
    // biome-ignore lint/suspicious/noExplicitAny: test fixture
  } as any);
}

const hmac: SigningConfig = {
  type: "hmac",
  secretEnv: "API_SECRET",
  keyIdEnv: "API_KEY",
  stringToSign: "{timestamp}{method}{path}{body}",
  headers: { "X-Key": "{keyId}", "X-Timestamp": "{timestamp}", "X-Signature": "{signature}" },
};

describe("auth.signing config", () => {
  it("adds an HMAC signer for every gated operation, with defaults", () => {
    const out = applyConfig(ir(), { auth: { signing: hmac } });
    expect(out.auth).toEqual([
      {
        id: "signing",
        kind: "hmac",
        secretEnv: "API_SECRET",
        keyIdEnv: "API_KEY",
        algorithm: "sha256",
        secretEncoding: "utf8",
        signatureEncoding: "hex",
        stringToSign: "{timestamp}{method}{path}{body}",
        headers: hmac.headers,
      },
    ]);
  });

  it("stands in for a named scheme, replacing it", () => {
    const key = { key: { type: "apiKey", in: "header", name: "X-Key" } };
    const out = applyConfig(ir(key, [{ key: [] }]), {
      auth: { signing: { ...hmac, scheme: "key", algorithm: "sha512" } },
    });
    expect(out.auth).toEqual([
      expect.objectContaining({ id: "key", kind: "hmac", scheme: "key", algorithm: "sha512" }),
    ]);
  });

  it("sets up SigV4, taking the spec's scheme, region and service unless given", () => {
    const gateway = {
      sigv4: {
        type: "apiKey",
        in: "header",
        name: "Authorization",
        "x-amazon-apigateway-authtype": "awsSigv4",
      },
    };
    const servers = [{ url: "https://a1.execute-api.eu-west-2.amazonaws.com/prod" }];
    const out = applyConfig(ir(gateway, [{ sigv4: [] }], servers), {
      auth: { signing: { type: "sigv4", service: "lambda" } },
    });
    expect(out.auth).toEqual([
      expect.objectContaining({
        id: "sigv4",
        kind: "sigv4",
        scheme: "sigv4",
        region: "eu-west-2",
        service: "lambda",
        accessKeyIdEnv: "AWS_ACCESS_KEY_ID",
      }),
    ]);
    // No scheme in the spec: a global signer, region from the servers.
    const plain = applyConfig(ir({}, undefined, servers), {
      auth: { signing: { type: "sigv4" } },
    });
    expect(plain.auth[0]).toMatchObject({ id: "signing", region: "eu-west-2" });
    expect(plain.auth[0]).not.toHaveProperty("scheme");
  });

  it("explains what's wrong", () => {
    const bad = (signing: unknown) => () =>
      applyConfig(ir(), { auth: { signing: signing as SigningConfig } });
    expect(bad({ type: "jwt" })).toThrow(/auth\.signing\.type/);
    expect(bad({ ...hmac, secretEnv: "not a var" })).toThrow(/secretEnv: expected an env var/);
    expect(bad({ ...hmac, algorithm: "md5" })).toThrow(/algorithm/);
    expect(bad({ ...hmac, stringToSign: "{method}{verb}" })).toThrow(
      /unknown placeholder \{verb\}/,
    );
    expect(bad({ ...hmac, headers: { "X-Ts": "{timestamp}" } })).toThrow(/\{signature\}/);
    expect(bad({ ...hmac, keyIdEnv: undefined })).toThrow(/\{keyId\} needs keyIdEnv/);
    expect(bad({ ...hmac, scheme: "nope" })).toThrow(/Candidates: none/);
    expect(bad({ type: "sigv4", region: "EU West" })).toThrow(/region/);
    expect(bad({ type: "jwt" })).toThrow(ConfigError);
    expect(bad(hmac)).not.toThrow();
  });
});
