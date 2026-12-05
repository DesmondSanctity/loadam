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

    expect(files["smoke.js"]).toContain("import { runFlow } from './flow.js'");
    expect(files["smoke.js"]).toContain("vus: 1");
    expect(files["smoke.js"]).toContain("iterations: 1");

    expect(files["load.js"]).toContain("import { runFlow } from './flow.js'");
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
      `http.post(buildUrl("/upload", undefined, undefined), 'loadam test bytes'`,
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
    expect(config).toContain(`h["Authorization"] = 'Bearer ' + t;`);
    expect(config).toContain("BASE_URL.replace(/^(https?:\\/\\/[^/]+).*$/i, '$1')");
  });

  it("sends cookie api keys as a Cookie header", () => {
    const ir = withAuth({ s: { type: "apiKey", in: "cookie", name: "session" } });
    expect(compileK6(ir).files["config.js"]).toContain(
      "h[\"Cookie\"] = `session=${__ENV.SESSION || ''}`;",
    );
  });
});
