import { fromOpenApi } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { ConfigError, applyConfig, findLoginCandidates, inferResourceGraph } from "../src/index.js";

const json = (schema: unknown) => ({ "application/json": { schema } });
const ok = { 200: { description: "ok" } };

// biome-ignore lint/suspicious/noExplicitAny: test fixture
function spec(extra: { paths?: any; schemes?: any; security?: any } = {}): any {
  return {
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    security: extra.security ?? [{ bearer: [] }],
    paths: {
      "/auth/login": {
        post: {
          operationId: "login",
          security: [],
          requestBody: {
            content: json({
              type: "object",
              required: ["email", "password"],
              properties: { email: { type: "string" }, password: { type: "string" } },
            }),
          },
          responses: {
            200: {
              description: "ok",
              content: json({
                type: "object",
                properties: {
                  data: {
                    type: "object",
                    properties: { token: { type: "string" }, expires_in: { type: "integer" } },
                  },
                },
              }),
            },
          },
        },
      },
      "/notes": { get: { operationId: "listNotes", responses: ok } },
      ...extra.paths,
    },
    components: {
      securitySchemes: extra.schemes ?? { bearer: { type: "http", scheme: "bearer" } },
    },
  };
}

describe("login detection", () => {
  it("adds a login profile for the bearer scheme, token nested in an envelope", () => {
    const ir = inferResourceGraph(fromOpenApi(spec()));
    const login = ir.auth.find((p) => p.kind === "login");
    expect(login).toEqual({
      id: "login",
      kind: "login",
      operationId: "login",
      body: { email: "${API_USER}", password: "${API_PASS}" },
      tokenPath: "data.token",
      expiresInPath: "data.expires_in",
      scheme: "bearer",
      source: "detected",
    });
    expect(ir.hints.login).toEqual({ detected: "login", candidates: ["login"] });
  });

  it("detects cookie sessions from a Set-Cookie response header", () => {
    const s = spec({ schemes: {}, security: [] });
    s.paths["/auth/login"].post.responses = {
      204: { description: "ok", headers: { "Set-Cookie": { schema: { type: "string" } } } },
    };
    const ir = inferResourceGraph(fromOpenApi(s));
    const login = ir.auth.find((p) => p.kind === "login");
    expect(login).toMatchObject({ operationId: "login", scheme: undefined });
    expect(login && "tokenPath" in login ? login.tokenPath : "x").toBeUndefined();
  });

  it("skips signup, refresh and gated operations", () => {
    const s = spec();
    const login = s.paths["/auth/login"];
    s.paths = {
      "/auth/register": login,
      "/auth/refresh": login,
      "/sessions": {
        post: { ...login.post, operationId: "createSession", security: [{ bearer: [] }] },
      },
      "/notes": s.paths["/notes"],
    };
    expect(findLoginCandidates(fromOpenApi(s))).toEqual([]);
  });

  it("fills other required fields from defaults, and gives up when it can't", () => {
    const s = spec();
    const body = s.paths["/auth/login"].post.requestBody.content["application/json"].schema;
    body.required.push("grant_type");
    body.properties.grant_type = { type: "string", enum: ["password"] };
    expect(findLoginCandidates(fromOpenApi(s))[0]?.body.grant_type).toBe("password");
    body.required.push("tenant");
    body.properties.tenant = { type: "string" };
    expect(findLoginCandidates(fromOpenApi(s))).toEqual([]);
  });

  it("adds nothing when it can't tell which scheme the token is for", () => {
    const ir = inferResourceGraph(
      fromOpenApi(
        spec({
          schemes: {
            a: { type: "http", scheme: "bearer" },
            b: { type: "http", scheme: "bearer" },
          },
          security: [{ a: [] }],
        }),
      ),
    );
    expect(ir.auth.some((p) => p.kind === "login")).toBe(false);
    expect(ir.hints.login).toMatchObject({ detected: undefined, candidates: ["login"] });
  });
});

describe("auth.login in loadam.config.json", () => {
  it("replaces the detected login", () => {
    const ir = inferResourceGraph(fromOpenApi(spec()));
    applyConfig(ir, {
      auth: {
        login: {
          operation: "POST /auth/login",
          body: { email: "${ME}", password: "${PW}" },
          token: "data.token",
          use: "X-Session: {token}",
        },
      },
    });
    const logins = ir.auth.filter((p) => p.kind === "login");
    expect(logins).toHaveLength(1);
    expect(logins[0]).toMatchObject({
      body: { email: "${ME}", password: "${PW}" },
      apply: { in: "header", name: "X-Session", format: "{token}" },
      scheme: "bearer",
      source: "config",
    });
  });

  it("login: false turns detection off", () => {
    const ir = inferResourceGraph(fromOpenApi(spec()));
    applyConfig(ir, { auth: { login: false } });
    expect(ir.auth.some((p) => p.kind === "login")).toBe(false);
  });

  it("reports unknown operations, schemes and bad `use` values", () => {
    const ir = () => inferResourceGraph(fromOpenApi(spec()));
    const body = { password: "${PW}" };
    expect(() => applyConfig(ir(), { auth: { login: { operation: "nope", body } } })).toThrow(
      ConfigError,
    );
    expect(() =>
      applyConfig(ir(), { auth: { login: { operation: "login", body, scheme: "zz" } } }),
    ).toThrow(/no security scheme "zz"/);
    expect(() =>
      applyConfig(ir(), { auth: { login: { operation: "login", body, use: "Bearer" } } }),
    ).toThrow(/expected "Header-Name/);
  });
});
