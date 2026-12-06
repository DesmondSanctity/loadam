import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fromOpenApi, fromOpenApiFile } from "@loadam/core";
import { inferResourceGraph } from "@loadam/graph";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildLinks, compileContract } from "../src/index.js";

const PETSTORE = resolve(__dirname, "../../../fixtures/specs/petstore.openapi.yaml");

async function petstore() {
  const ir = inferResourceGraph(await fromOpenApiFile(PETSTORE));
  const spec = await readFile(PETSTORE, "utf8");
  return { ir, spec };
}

describe("compileContract — petstore", () => {
  it("emits the expected file set", async () => {
    const { ir, spec } = await petstore();
    const { files } = compileContract(ir, spec);
    expect(Object.keys(files).sort()).toEqual(
      [
        ".env.example",
        "README.md",
        "conftest.py",
        "loadam_hooks.py",
        "openapi.yaml",
        "pyproject.toml",
        "schemathesis.toml",
        "test_contract.py",
      ].sort(),
    );
  });

  it("pins Schemathesis 4 and uses its loader", async () => {
    const { ir, spec } = await petstore();
    const { files } = compileContract(ir, spec, { baseUrl: "http://localhost:4010" });
    expect(files["pyproject.toml"]).toContain('"schemathesis>=4,<5"');
    expect(files["conftest.py"]).toContain("schemathesis.openapi.from_path(");
    expect(files["conftest.py"]).not.toContain("schemathesis.from_path(");
    expect(files["loadam_hooks.py"]).toContain('os.getenv("BASE_URL", "http://localhost:4010")');
  });

  it("applies the spec's apiKey through an auth provider", async () => {
    const { ir, spec } = await petstore();
    const { files, envVars } = compileContract(ir, spec);
    expect(files["loadam_hooks.py"]).toContain("@schemathesis.auth()");
    expect(files["loadam_hooks.py"]).toContain(
      'out["headers"]["X-API-Key"] = os.getenv("X_API_KEY")',
    );
    expect(envVars).toContain("X_API_KEY");
  });

  it("runs every check, derandomized", async () => {
    const { ir, spec } = await petstore();
    const { files } = compileContract(ir, spec, { examples: 50 });
    const t = files["test_contract.py"];
    expect(t).toContain("@schema.parametrize()");
    expect(t).toContain("max_examples=50");
    expect(t).toContain("derandomize=True");
    expect(t).toContain("case.call_and_validate(**TLS)");
  });

  it("adds links from the resource graph and a stateful test", async () => {
    const { ir, spec } = await petstore();
    const { files, linksAdded } = compileContract(ir, spec);
    expect(linksAdded).toBeGreaterThan(0);
    const doc = parse(files["openapi.yaml"] as string);
    // createPet answers 201 with no body, so the id comes from the list.
    expect(doc.paths["/pets"].post.responses["201"].links).toBeUndefined();
    const links = doc.paths["/pets"].get.responses["200"].links;
    expect(links.loadam_showPetById).toMatchObject({
      operationId: "showPetById",
      parameters: { petId: "$response.body#/0/id" },
    });
    // DELETE → GET on the same id, so use-after-delete is reachable.
    const del = doc.paths["/pets/{petId}"].delete.responses["204"].links;
    expect(del.loadam_showPetById.parameters).toEqual({ petId: "$request.path.petId" });
    expect(files["test_contract.py"]).toContain("def test_stateful():");
    expect(files["test_contract.py"]).toContain('"--phases", "stateful"');
  });

  it("can skip links: spec copied verbatim, no stateful test", async () => {
    const { ir, spec } = await petstore();
    const { files, linksAdded } = compileContract(ir, spec, { links: false });
    expect(linksAdded).toBe(0);
    expect(files["openapi.yaml"]).toBe(spec.endsWith("\n") ? spec : `${spec}\n`);
    expect(files["test_contract.py"]).not.toContain("test_stateful");
  });
});

// biome-ignore lint/suspicious/noExplicitAny: test fixture
const refSpec: any = {
  openapi: "3.0.3",
  info: { title: "t", version: "1" },
  paths: {
    "/customers": {
      post: {
        operationId: "createCustomer",
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { name: { type: "string" } } },
            },
          },
        },
        responses: {
          201: {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { data: { $ref: "#/components/schemas/Customer" } },
                },
              },
            },
          },
        },
      },
    },
    "/customers/{customerId}": {
      get: {
        operationId: "getCustomer",
        parameters: [
          { name: "customerId", in: "path", required: true, schema: { type: "integer" } },
        ],
        responses: { 200: { description: "ok" } },
      },
    },
    "/orders": {
      post: {
        operationId: "createOrder",
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { customerId: { type: "integer" } } },
            },
          },
        },
        responses: { 201: { description: "ok" } },
      },
    },
  },
  components: {
    schemas: { Customer: { type: "object", properties: { id: { type: "integer" } } } },
  },
};

describe("links and check settings", () => {
  it("points into a response envelope", () => {
    const ir = inferResourceGraph(fromOpenApi(structuredClone(refSpec)));
    const links = buildLinks(ir);
    expect(links.createCustomer?.["201"]?.loadam_getCustomer?.parameters).toEqual({
      customerId: "$response.body#/data/id",
    });
  });

  it("skips 'valid data rejected' only where bodies reference other resources", () => {
    const ir = inferResourceGraph(fromOpenApi(structuredClone(refSpec)));
    const { files } = compileContract(ir, JSON.stringify(refSpec));
    const toml = files["schemathesis.toml"] as string;
    expect(toml).toContain('include-name = "POST /orders"');
    expect(toml).toContain("checks.positive_data_acceptance.enabled = false");
    expect(toml).not.toContain("POST /customers");
  });
});

describe("signed requests", () => {
  const spec = {
    openapi: "3.0.3",
    info: { title: "t", version: "1" },
    servers: [{ url: "https://a1.execute-api.eu-west-1.amazonaws.com/prod" }],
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
  };

  it("signs the prepared request through a before_call hook", () => {
    // biome-ignore lint/suspicious/noExplicitAny: test fixture
    const ir = inferResourceGraph(fromOpenApi(spec as any));
    const hooks = compileContract(ir, JSON.stringify(spec)).files["loadam_hooks.py"]!;
    expect(hooks).toContain("class _Signer(requests.auth.AuthBase):");
    expect(hooks).toContain(
      `_sigv4_sign(r, "eu-west-1", "execute-api", os.getenv("AWS_ACCESS_KEY_ID"), os.getenv("AWS_SECRET_ACCESS_KEY"), os.getenv("AWS_SESSION_TOKEN"))`,
    );
    expect(hooks).toContain("@schemathesis.hook\ndef before_call(context, case, kwargs):");
    expect(hooks).toContain('    if not _bad_headers(case):\n        kwargs["auth"] = SIGNER');
    for (const imp of [
      "import hashlib",
      "import hmac",
      "import secrets",
      "import requests",
      "from urllib.parse import quote, unquote_plus, urlsplit",
    ])
      expect(hooks).toContain(imp);
    expect(hooks).toContain(
      '_SIGNED_HEADERS = {"authorization", "x-amz-content-sha256", "x-amz-date", "x-amz-security-token"}',
    );
    expect(hooks).not.toContain("_hmac_sign(r, json.loads");
  });
});
