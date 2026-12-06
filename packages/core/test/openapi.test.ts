import { describe, expect, it } from "vitest";
import { awsRegionService, fromOpenApi, fromOpenApiFile, parseIR } from "../src/index.js";

const PETSTORE = new URL("../../../fixtures/specs/petstore.openapi.yaml", import.meta.url).pathname;

describe("openapi adapter — petstore", () => {
  it("produces a valid IR", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    expect(() => parseIR(ir)).not.toThrow();
  });

  it("captures meta correctly", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    expect(ir.meta.title).toBe("Swagger Petstore");
    expect(ir.meta.version).toBe("1.0.0");
    expect(ir.meta.source.kind).toBe("openapi");
    expect(ir.meta.source.sourceVersion).toBe("3.0.3");
  });

  it("extracts servers", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    expect(ir.servers).toHaveLength(1);
    expect(ir.servers[0]?.url).toBe("https://petstore.example.com/v1");
  });

  it("extracts apiKey auth profile", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    const apiKey = ir.auth.find((a) => a.id === "apiKeyAuth");
    expect(apiKey).toBeDefined();
    expect(apiKey?.kind).toBe("apiKey");
    if (apiKey?.kind === "apiKey") {
      expect(apiKey.in).toBe("header");
      expect(apiKey.name).toBe("X-API-Key");
    }
  });

  it("extracts all 4 operations with correct ids and methods", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    const ids = ir.operations.map((o) => o.id).sort();
    expect(ids).toEqual(["createPet", "deletePet", "listPets", "showPetById"]);

    const list = ir.operations.find((o) => o.id === "listPets");
    expect(list?.method).toBe("GET");
    expect(list?.path).toBe("/pets");
    expect(list?.safety).toBe("safe");

    const create = ir.operations.find((o) => o.id === "createPet");
    expect(create?.method).toBe("POST");
    expect(create?.safety).toBe("mutating");
    expect(create?.body?.required).toBe(true);

    const del = ir.operations.find((o) => o.id === "deletePet");
    expect(del?.safety).toBe("destructive");
  });

  it("captures path params as required", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    const show = ir.operations.find((o) => o.id === "showPetById");
    expect(show?.pathParams).toHaveLength(1);
    expect(show?.pathParams[0]?.name).toBe("petId");
    expect(show?.pathParams[0]?.required).toBe(true);
  });

  it("captures query params as optional when not required", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    const list = ir.operations.find((o) => o.id === "listPets");
    expect(list?.queryParams).toHaveLength(1);
    expect(list?.queryParams[0]?.name).toBe("limit");
    expect(list?.queryParams[0]?.required).toBe(false);
  });

  it("registers component schemas under canonical ids", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    expect(ir.schemas["#/components/schemas/Pet"]).toBeDefined();
    expect(ir.schemas["#/components/schemas/NewPet"]).toBeDefined();
    expect(ir.schemas["#/components/schemas/Pets"]).toBeDefined();
    expect(ir.schemas["#/components/schemas/Error"]).toBeDefined();
  });

  it("preserves $refs in request bodies", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    const create = ir.operations.find((o) => o.id === "createPet");
    const jsonBody = create?.body?.contentTypes["application/json"];
    expect(jsonBody?.schema).toBe("#/components/schemas/NewPet");
  });

  it("captures global security as auth refs on operations", async () => {
    const ir = await fromOpenApiFile(PETSTORE);
    for (const op of ir.operations) {
      expect(op.security).toEqual([{ profileId: "apiKeyAuth" }]);
    }
  });
});

describe("openapi adapter — OAuth2 flows and mutual TLS", () => {
  const docWith = (schemes: Record<string, unknown>) =>
    ({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {},
      components: { securitySchemes: schemes },
    }) as unknown as Parameters<typeof fromOpenApi>[0];
  const authOf = (scheme: unknown) => fromOpenApi(docWith({ oauth: scheme })).auth[0];

  it("prefers client credentials over every other flow", () => {
    const p = authOf({
      type: "oauth2",
      flows: {
        password: { tokenUrl: "/pw", scopes: {} },
        clientCredentials: { tokenUrl: "/cc", scopes: { read: "" } },
      },
    });
    expect(p).toMatchObject({ kind: "oauth2_cc", tokenUrl: "/cc", scopes: ["read"] });
  });

  it("maps the password flow to the password grant", () => {
    const p = authOf({
      type: "oauth2",
      flows: {
        authorizationCode: { authorizationUrl: "/a", tokenUrl: "/t", scopes: {} },
        password: { tokenUrl: "/token", scopes: {} },
      },
    });
    expect(p).toEqual({
      id: "oauth",
      kind: "oauth2_password",
      tokenUrl: "/token",
      usernameEnv: "OAUTH_USERNAME",
      passwordEnv: "OAUTH_PASSWORD",
      clientIdEnv: "OAUTH_CLIENT_ID",
      clientSecretEnv: "OAUTH_CLIENT_SECRET",
      scopes: undefined,
    });
  });

  it("maps the authorization-code flow to a refresh token, using refreshUrl when given", () => {
    const p = authOf({
      type: "oauth2",
      flows: {
        authorizationCode: {
          authorizationUrl: "/authorize",
          tokenUrl: "/token",
          refreshUrl: "/refresh",
          scopes: { "notes:read": "" },
        },
      },
    });
    expect(p).toMatchObject({
      kind: "oauth2_refresh",
      tokenUrl: "/refresh",
      refreshTokenEnv: "OAUTH_REFRESH_TOKEN",
      clientIdEnv: "OAUTH_CLIENT_ID",
      scopes: ["notes:read"],
    });
  });

  it("skips implicit-only schemes, which have no token endpoint", () => {
    const ir = fromOpenApi(
      docWith({
        oauth: { type: "oauth2", flows: { implicit: { authorizationUrl: "/a", scopes: {} } } },
      }),
    );
    expect(ir.auth).toEqual([{ id: "none", kind: "none" }]);
  });

  it("maps mutualTLS to an mtls profile", () => {
    expect(fromOpenApi(docWith({ cert: { type: "mutualTLS" } })).auth[0]).toEqual({
      id: "cert",
      kind: "mtls",
    });
  });

  const gateway = {
    type: "apiKey",
    name: "Authorization",
    in: "header",
    "x-amazon-apigateway-authtype": "awsSigv4",
  };

  it("maps an API Gateway awsSigv4 scheme to sigv4, region and service from the host", () => {
    const doc = {
      ...docWith({ sigv4: gateway }),
      servers: [{ url: "https://abc123.execute-api.eu-west-1.amazonaws.com/prod" }],
    } as Parameters<typeof fromOpenApi>[0];
    expect(fromOpenApi(doc).auth[0]).toEqual({
      id: "sigv4",
      kind: "sigv4",
      region: "eu-west-1",
      service: "execute-api",
      accessKeyIdEnv: "AWS_ACCESS_KEY_ID",
      secretAccessKeyEnv: "AWS_SECRET_ACCESS_KEY",
      sessionTokenEnv: "AWS_SESSION_TOKEN",
    });
  });

  it("defaults sigv4 to us-east-1 execute-api, and knows Lambda function URLs", () => {
    expect(fromOpenApi(docWith({ sigv4: gateway })).auth[0]).toMatchObject({
      region: "us-east-1",
      service: "execute-api",
    });
    expect(awsRegionService(["https://xyz.lambda-url.ap-south-1.on.aws/"])).toEqual({
      region: "ap-south-1",
      service: "lambda",
    });
    // A plain API key on Authorization stays an API key.
    const { "x-amazon-apigateway-authtype": _, ...plain } = gateway;
    expect(fromOpenApi(docWith({ key: plain })).auth[0]).toMatchObject({ kind: "apiKey" });
  });
});
