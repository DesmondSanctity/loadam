import { resolve } from "node:path";
import { fromOpenApi, fromOpenApiFile } from "@loadam/core";
import { inferResourceGraph } from "@loadam/graph";
import { describe, expect, it } from "vitest";
import { compileK6 } from "../src/index.js";

const PETSTORE = resolve(__dirname, "../../../fixtures/specs/petstore.openapi.yaml");

describe("compileK6 — petstore", () => {
  it("emits the expected file set", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir);
    const names = Object.keys(files).sort();
    expect(names).toEqual(
      [
        ".env.example",
        ".gitignore",
        "README.md",
        "config.js",
        "fixtures.json",
        "flow.js",
        "load.js",
        "package.json",
        "smoke.js",
      ].sort(),
    );
  });

  it("smoke.js + load.js import the shared flow and have valid options", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir);

    expect(files["smoke.js"]).toContain("import { preflight, runFlow } from './flow.js'");
    expect(files["smoke.js"]).toContain("export function setup()");
    expect(files["smoke.js"]).toContain("vus: 1");
    expect(files["smoke.js"]).toContain("iterations: 1");

    expect(files["load.js"]).toContain("import { preflight, runFlow } from './flow.js'");
    expect(files["load.js"]).toContain("stages:");
    expect(files["load.js"]).toContain("runFlow(__ITER)");
  });

  it("flow.js orders ops sensibly: list → create → read → delete for Pet", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir);
    const flow = files["flow.js"]!;
    const idx = (s: string) => flow.indexOf(s);
    expect(idx("listPets")).toBeGreaterThan(-1);
    expect(idx("createPet")).toBeGreaterThan(-1);
    expect(idx("showPetById")).toBeGreaterThan(-1);
    expect(idx("deletePet")).toBeGreaterThan(-1);
    expect(idx("listPets")).toBeLessThan(idx("createPet"));
    expect(idx("createPet")).toBeLessThan(idx("showPetById"));
    expect(idx("showPetById")).toBeLessThan(idx("deletePet"));
  });

  it("coerces numeric ids from URLs with a working regex", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const flow = compileK6(ir).files["flow.js"]!;
    // Template literals eat single backslashes; the emitted JS must keep them.
    expect(flow).toContain(String.raw`/^-?\d+(\.\d+)?$/`);
  });

  it("captures created Pet id from createPet response and reuses it", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir);
    const flow = files["flow.js"]!;
    // createPet stores the new id under state['Pet']; listPets harvests ids as a fallback.
    expect(flow).toContain('__captureCreated(state, "Pet", resp)');
    expect(flow).toContain('__captureListed(state, "Pet", resp)');
    // Path params must carry their resource kind, or state is never consulted.
    expect(flow).toContain('pickPathParam("showPetById", "petId", state, "Pet", __ITER)');
    expect(flow).toContain('pickPathParam("deletePet", "petId", state, "Pet", __ITER)');
    expect(flow).toContain('const ID_FIELDS = {"Pet":{"field":"id","type":"integer"}}');
  });

  it("runs deletes after every other op, children before parents", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir);
    const flow = files["flow.js"]!;
    const calls = [...flow.matchAll(/tags: \{ name: "(\w+)" \}/g)].map((m) => m[1]);
    expect(calls[calls.length - 1]).toBe("deletePet");
  });

  it("emits an apiKey header from petstore auth", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir);
    const config = files["config.js"]!;
    // petstore.yaml declares an apiKey scheme with header X-API-Key
    expect(config).toContain("X-API-Key");
    // never inline secrets
    expect(config).not.toMatch(/sk_test/);
  });

  it("fixtures.json contains pre-generated bodies for createPet", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files, fixtures } = compileK6(ir, { fixtureSize: 5, seed: 42 });
    expect(fixtures.byOperationId.createPet?.bodies).toBeDefined();
    expect(fixtures.byOperationId.createPet!.bodies!.length).toBe(5);
    // body should match NewPet schema (name + tag) — name is required
    const first = fixtures.byOperationId.createPet!.bodies![0] as Record<string, unknown>;
    expect(first.name).toBeTypeOf("string");
  });

  it("honors --target via the baseUrl option", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir, { baseUrl: "http://localhost:4010" });
    expect(files["config.js"]).toContain("http://localhost:4010");
  });

  it("package.json + .env.example look sane", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    inferResourceGraph(ir);
    const { files } = compileK6(ir);
    const pkg = JSON.parse(files["package.json"]!);
    expect(pkg.scripts).toEqual({
      smoke: "k6 run smoke.js",
      load: "k6 run load.js",
    });
    expect(files[".env.example"]).toContain("BASE_URL=");
  });
});

describe("compileK6 — query params and body encodings", () => {
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  const spec: any = {
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    paths: {
      "/pet/findByStatus": {
        get: {
          operationId: "findByStatus",
          parameters: [
            {
              name: "status",
              in: "query",
              required: true,
              schema: { type: "string", enum: ["available", "sold"], default: "available" },
            },
          ],
          responses: { 200: { description: "ok" } },
        },
      },
      "/upload": {
        post: {
          operationId: "upload",
          requestBody: {
            content: {
              "application/octet-stream": { schema: { type: "string", format: "binary" } },
            },
          },
          responses: { 200: { description: "ok" } },
        },
      },
      "/form": {
        post: {
          operationId: "form",
          requestBody: {
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  properties: {
                    file: { type: "string", format: "binary" },
                    note: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { 200: { description: "ok" } },
        },
      },
    },
  };

  it("stores required query params one object per sample, so flow.js can send them", async () => {
    const ir = inferResourceGraph(fromOpenApi(spec));
    const { fixtures, files } = compileK6(ir);
    const rows = fixtures.byOperationId.findByStatus?.queryParams;
    expect(Array.isArray(rows)).toBe(true);
    expect(rows?.[0]).toEqual({ status: "available" });
    expect(files["flow.js"]).toContain("pickFixture(\"findByStatus\", 'queryParams', __ITER)");
  });

  it("sends raw bytes with the declared content type for octet-stream bodies", async () => {
    const ir = inferResourceGraph(fromOpenApi(spec));
    const flow = compileK6(ir).files["flow.js"]!;
    expect(flow).toContain(
      `http.post(buildUrl("/upload", undefined, undefined, __a.query), 'loadam test bytes'`,
    );
    expect(flow).toContain(`'Content-Type': "application/octet-stream"`);
  });

  it("sends multipart bodies with file parts and no hand-set content type", async () => {
    const ir = inferResourceGraph(fromOpenApi(spec));
    const flow = compileK6(ir).files["flow.js"]!;
    expect(flow).toMatch(/__multipart\(withRefs\("form".*\["file"\]\)/);
  });

  it("repeats array query values instead of joining them", async () => {
    const ir = inferResourceGraph(fromOpenApi(spec));
    const config = compileK6(ir).files["config.js"]!;
    expect(config).toContain("const values = Array.isArray(v) ? v : [v];");
  });
});

describe("compileK6 — auth", () => {
  const withAuth = (securitySchemes: unknown) =>
    inferResourceGraph(
      fromOpenApi({
        openapi: "3.0.3",
        info: { title: "t", version: "1" },
        paths: { "/x": { get: { operationId: "x", responses: { 200: { description: "ok" } } } } },
        components: { securitySchemes },
        // biome-ignore lint/suspicious/noExplicitAny: test fixture
      } as any),
    );

  it("fetches and caches an OAuth2 client-credentials token per VU", () => {
    const ir = withAuth({
      oauth: {
        type: "oauth2",
        flows: { clientCredentials: { tokenUrl: "/oauth/token", scopes: {} } },
      },
    });
    const { files, auth } = compileK6(ir);
    const config = files["config.js"]!;
    expect(auth.envVars).toEqual(["OAUTH_CLIENT_ID", "OAUTH_CLIENT_SECRET"]);
    expect(config).toContain("import http from 'k6/http';");
    expect(config).toContain("function __oauth_oauth()");
    expect(config).toContain(`h['Authorization'] = 'Bearer ' + t;`);
    expect(config).toContain("BASE_URL.replace(/^(https?:\\/\\/[^/]+).*$/i, '$1')");
    // Fetched again before it expires, not cached forever.
    expect(config).toContain("expiresIn: Number(b.expires_in) || 0");
    expect(config).toContain("function __cached(id, fetchFn)");
  });

  it("swaps a username and password for tokens (password grant)", () => {
    const ir = withAuth({
      oauth: { type: "oauth2", flows: { password: { tokenUrl: "/token", scopes: { read: "" } } } },
    });
    const { files, auth } = compileK6(ir);
    const config = files["config.js"]!;
    expect(auth.envVars).toEqual(["OAUTH_PASSWORD", "OAUTH_USERNAME"]);
    expect(auth.optionalEnvVars).toEqual(["OAUTH_CLIENT_ID", "OAUTH_CLIENT_SECRET"]);
    expect(config).toContain(
      `{ grant_type: "password", username: __env("OAUTH_USERNAME"), password: __env("OAUTH_PASSWORD"), scope: "read" }`,
    );
    // Wrong credentials stop the run before load: the preflight tries the grant.
    expect(config).toContain("OAuth2 password token request to /token failed");
    expect(files[".env.example"]).toContain("# OAUTH_CLIENT_ID=");
  });

  it("uses a refresh token, keeping the rotated one per VU", () => {
    const ir = withAuth({
      oauth: {
        type: "oauth2",
        flows: {
          authorizationCode: { authorizationUrl: "/a", tokenUrl: "/token", scopes: {} },
        },
      },
    });
    const { files, auth } = compileK6(ir);
    const config = files["config.js"]!;
    expect(auth.envVars).toEqual(["OAUTH_CLIENT_ID", "OAUTH_REFRESH_TOKEN"]);
    expect(config).toContain(`refresh_token: __refresh["oauth"] || __env("OAUTH_REFRESH_TOKEN")`);
    expect(config).toContain(
      "if (form.grant_type === 'refresh_token' && b.refresh_token) __refresh[id] = String(b.refresh_token);",
    );
    expect(config).toContain("If your provider rotates refresh tokens");
  });

  it("sends the client in a Basic header when clientAuth is basic", () => {
    const ir = withAuth({
      oauth: { type: "oauth2", flows: { clientCredentials: { tokenUrl: "/t", scopes: {} } } },
    });
    const p = ir.auth[0]!;
    if (p.kind === "oauth2_cc") p.clientAuth = "basic";
    const config = compileK6(ir).files["config.js"]!;
    expect(config).toContain(`__env("OAUTH_CLIENT_ID"), __env("OAUTH_CLIENT_SECRET"), true);`);
  });

  it("sends a client certificate only when one is configured", () => {
    const ir = withAuth({ cert: { type: "mutualTLS" } });
    const { files } = compileK6(ir);
    expect(files["config.js"]).toContain("export const TLS_AUTH = (function () {");
    expect(files["config.js"]).toContain("ready: function () { return TLS_AUTH.length > 0; }");
    for (const f of ["smoke.js", "load.js"])
      expect(files[f]).toContain("...(TLS_AUTH.length > 0 ? { tlsAuth: TLS_AUTH } : {}),");
  });

  it("sends cookie api keys as a Cookie header", () => {
    const ir = withAuth({ s: { type: "apiKey", in: "cookie", name: "session" } });
    expect(compileK6(ir).files["config.js"]).toContain(
      `const v = __env("SESSION"); if (v) __cookie(h, "session", v);`,
    );
  });
});

describe("compileK6 — per-operation security", () => {
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  const spec: any = {
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    security: [{ bearer: [] }],
    paths: {
      "/health": {
        get: { operationId: "health", security: [], responses: { 200: { description: "ok" } } },
      },
      "/items": {
        get: { operationId: "listItems", responses: { 200: { description: "ok" } } },
      },
      "/admin": {
        get: {
          operationId: "admin",
          security: [{ key: [] }, { bearer: [], key: [] }],
          responses: { 200: { description: "ok" } },
        },
      },
      "/maybe": {
        get: {
          operationId: "maybe",
          security: [{}, { bearer: [] }],
          responses: { 200: { description: "ok" } },
        },
      },
    },
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer" },
        key: { type: "apiKey", in: "header", name: "X-Admin-Key" },
      },
    },
  };
  const compiled = () => {
    const ir = inferResourceGraph(fromOpenApi(spec));
    return { ir, ...compileK6(ir) };
  };
  const op = (ir: ReturnType<typeof fromOpenApi>, id: string) =>
    ir.operations.find((o) => o.id === id)!;

  it("keeps the spec's requirement sets in the IR, with [] for public ops", () => {
    const ir = fromOpenApi(spec);
    expect(op(ir, "health").securityRequirements).toEqual([]);
    expect(op(ir, "listItems").securityRequirements).toEqual([[{ profileId: "bearer" }]]);
    expect(op(ir, "admin").securityRequirements).toHaveLength(2);
  });

  it("sends no credentials to public operations", () => {
    const { ir, auth, files } = compiled();
    expect(auth.setsFor(op(ir, "health"))).toEqual([]);
    const flow = files["flow.js"]!;
    const health = flow.slice(flow.indexOf("— health"), flow.indexOf("— listItems"));
    expect(health).toContain("const __a = { headers: {}, query: {} };");
    expect(health).not.toContain("authFor");
  });

  it("scopes each operation to its own schemes, preferring authenticated options", () => {
    const { ir, auth } = compiled();
    expect(auth.setsFor(op(ir, "listItems"))).toEqual([["bearer"]]);
    expect(auth.setsFor(op(ir, "admin"))).toEqual([["key"], ["bearer", "key"]]);
    expect(auth.setsFor(op(ir, "maybe"))).toEqual([["bearer"], []]);
  });

  it("falls back to every scheme when the spec declares no security", () => {
    const { security: _s, ...noSecurity } = spec;
    const paths = {
      "/items": { get: { operationId: "listItems", responses: { 200: { description: "ok" } } } },
    };
    const ir = inferResourceGraph(fromOpenApi({ ...noSecurity, paths }));
    expect(compileK6(ir).auth.setsFor(op(ir, "listItems"))).toEqual([["bearer", "key"]]);
  });

  it("probes a gated list op in setup() and aborts on 401", () => {
    const flow = compiled().files["flow.js"]!;
    expect(flow).toContain('buildUrl("/items", undefined, undefined, a.query)');
    expect(flow).toContain("exec.test.abort('loadam: auth check failed: GET /items returned 401");
    expect(flow).toContain("__ENV.LOADAM_PREFLIGHT === '0'");
  });

  it("retries once with fresh credentials after a 401", () => {
    const flow = compiled().files["flow.js"]!;
    expect(flow).toContain(
      "if (resp.status === 401 && renewAuth(authFor(__sets).ids)) resp = __send(authFor(__sets));",
    );
  });
});

describe("compileK6 — login flows", () => {
  type Json = Record<string, unknown>;
  const spec = (
    responses: Json,
    schemes: Json = { bearer: { type: "http", scheme: "bearer" } },
  ): Parameters<typeof fromOpenApi>[0] => ({
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    ...(Object.keys(schemes).length ? { security: [{ bearer: [] }] } : {}),
    paths: {
      "/auth/login": {
        post: {
          operationId: "login",
          security: [],
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { email: { type: "string" }, password: { type: "string" } },
                },
              },
            },
          },
          responses,
        },
      },
      "/auth/logout": {
        post: { operationId: "logout", responses: { 204: { description: "ok" } } },
      },
      "/notes": { get: { operationId: "listNotes", responses: { 200: { description: "ok" } } } },
    },
    components: { securitySchemes: schemes },
  });
  const tokenResponse = {
    200: {
      description: "ok",
      content: {
        "application/json": {
          schema: { type: "object", properties: { access_token: { type: "string" } } },
        },
      },
    },
  };

  it("logs in per VU for the bearer scheme, keeping login and logout out of the flow", () => {
    const ir = inferResourceGraph(fromOpenApi(spec(tokenResponse)));
    const { files, auth } = compileK6(ir);
    const config = files["config.js"]!;
    expect(auth.envVars).toEqual(["API_PASS", "API_USER"]);
    expect(auth.loginOps).toEqual(["login"]);
    expect(config).toContain("function __login_login()");
    expect(config).toContain(`"email": __env("API_USER"), "password": __env("API_PASS")`);
    expect(config).toContain("tags: { name: '__auth' }");
    expect(config).toContain(`__get(b, "access_token")`);
    // A fixed API_TOKEN still wins when it is set.
    expect(config).toContain(
      `const s = __env("API_TOKEN"); if (s) { h['Authorization'] = 'Bearer ' + s; return; }`,
    );
    expect(config).toContain(`const RENEW = {"login":"login","bearer":"login"};`);
    const flow = files["flow.js"]!;
    expect(flow).not.toContain('name: "login"');
    expect(flow).not.toContain('name: "logout"');
    expect(flow).toContain('name: "listNotes"');
  });

  it("keeps cookie sessions itself, since k6 empties the jar every iteration", () => {
    const ir = inferResourceGraph(
      fromOpenApi(
        spec(
          { 204: { description: "ok", headers: { "Set-Cookie": { schema: { type: "string" } } } } },
          {},
        ),
      ),
    );
    const config = compileK6(ir).files["config.js"]!;
    expect(config).toContain("res.cookies[n][0].value");
    expect(config).toContain("expiresIn: __cookieTtl(res)");
    expect(config).toContain(`h['Cookie'] = (h['Cookie'] ? h['Cookie'] + '; ' : '') + t;`);
    expect(config).toContain('const DEFAULT_SETS = [["login"]];');
  });

  it("renews tokens before they expire, from expires_in or the JWT exp claim", () => {
    const config = compileK6(inferResourceGraph(fromOpenApi(spec(tokenResponse)))).files[
      "config.js"
    ]!;
    expect(config).toContain(
      "const exp = got.expiresIn > 0 ? now + got.expiresIn * 1000 : __jwtExp(got.token);",
    );
    expect(config).toContain("encoding.b64decode(parts[1], 'rawurl', 's')");
    expect(config).toContain("Math.min((exp - now) * 0.1, 30000)");
  });

  it("checks the login in setup() before sending load", () => {
    const flow = compileK6(inferResourceGraph(fromOpenApi(spec(tokenResponse)))).files["flow.js"]!;
    expect(flow).toContain("const failed = checkLogins();");
  });
});
