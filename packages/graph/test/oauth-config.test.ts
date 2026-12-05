import { fromOpenApi } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { ConfigError, type OAuth2Config, applyConfig } from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: test fixture
function ir(schemes: any, security: any = [{ oauth: [] }]) {
  return fromOpenApi({
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    security,
    paths: {
      "/notes": { get: { operationId: "listNotes", responses: { 200: { description: "ok" } } } },
    },
    components: { securitySchemes: schemes },
    // biome-ignore lint/suspicious/noExplicitAny: test fixture
  } as any);
}

const codeFlow = {
  oauth: {
    type: "oauth2",
    flows: {
      authorizationCode: {
        authorizationUrl: "/authorize",
        tokenUrl: "/token",
        scopes: { read: "" },
      },
    },
  },
};

describe("auth.oauth2 config", () => {
  it("switches a scheme to another grant, keeping its token URL and scopes", () => {
    const out = applyConfig(ir(codeFlow), { auth: { oauth2: { grant: "password" } } });
    expect(out.auth).toEqual([
      {
        id: "oauth",
        kind: "oauth2_password",
        tokenUrl: "/token",
        usernameEnv: "OAUTH_USERNAME",
        passwordEnv: "OAUTH_PASSWORD",
        clientIdEnv: "OAUTH_CLIENT_ID",
        clientSecretEnv: "OAUTH_CLIENT_SECRET",
        scopes: ["read"],
      },
    ]);
  });

  it("sets clientAuth and overrides the token URL", () => {
    const out = applyConfig(ir(codeFlow), {
      auth: { oauth2: { grant: "refresh_token", tokenUrl: "https://idp/t", clientAuth: "basic" } },
    });
    expect(out.auth[0]).toMatchObject({
      kind: "oauth2_refresh",
      tokenUrl: "https://idp/t",
      clientAuth: "basic",
    });
  });

  it("sets up an openIdConnect scheme, which loadam can't map from the spec", () => {
    const oidc = { oidc: { type: "openIdConnect", openIdConnectUrl: "https://idp/.well-known" } };
    const base = ir(oidc, [{ oidc: [] }]);
    expect(base.auth).toEqual([{ id: "none", kind: "none" }]);
    const out = applyConfig(base, {
      auth: { oauth2: { grant: "client_credentials", tokenUrl: "https://idp/token" } },
    });
    expect(out.auth).toEqual([
      expect.objectContaining({ id: "oidc", kind: "oauth2_cc", tokenUrl: "https://idp/token" }),
    ]);
  });

  it("explains what's wrong", () => {
    const bad =
      (oauth2: unknown, schemes = codeFlow) =>
      () =>
        applyConfig(ir(schemes), { auth: { oauth2: oauth2 as OAuth2Config } });
    expect(bad({ grant: "implicit" })).toThrow(/auth\.oauth2\.grant/);
    expect(bad({ grant: "password", clientAuth: "jwt" })).toThrow(/clientAuth/);
    expect(bad({ grant: "password", scheme: "nope" })).toThrow(/Candidates: oauth/);
    const oidc = { oidc: { type: "openIdConnect", openIdConnectUrl: "https://idp" } };
    expect(() =>
      applyConfig(ir(oidc, [{ oidc: [] }]), { auth: { oauth2: { grant: "password" } } }),
    ).toThrow(/has no token URL/);
    expect(bad({ grant: "password" })).not.toThrow();
    expect(bad({ grant: "x" })).toThrow(ConfigError);
  });
});
