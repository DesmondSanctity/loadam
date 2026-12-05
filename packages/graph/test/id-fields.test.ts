import { fromOpenApi } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { inferResourceGraph } from "../src/index.js";

const json = (schema: unknown) => ({ "application/json": { schema } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const pathParam = (name: string, type = "string") => ({
  name,
  in: "path",
  required: true,
  schema: { type },
});

// biome-ignore lint/suspicious/noExplicitAny: test fixture
const spec: any = {
  openapi: "3.0.3",
  info: { title: "t", version: "1" },
  paths: {
    "/users": {
      get: {
        operationId: "listUsers",
        responses: {
          200: {
            description: "ok",
            content: json({
              type: "object",
              properties: {
                data: { type: "array", items: ref("User") },
                total: { type: "integer" },
              },
            }),
          },
        },
      },
    },
    "/users/{userId}": {
      get: {
        operationId: "getUser",
        parameters: [pathParam("userId")],
        responses: {
          200: {
            description: "ok",
            content: json({ type: "object", properties: { data: ref("User") } }),
          },
        },
      },
    },
    "/users/{userId}/posts/{postId}": {
      get: {
        operationId: "getPost",
        parameters: [pathParam("userId"), pathParam("postId", "integer")],
        responses: { 200: { description: "ok", content: json(ref("Post")) } },
      },
    },
    "/products/{sku}": {
      get: {
        operationId: "getProduct",
        parameters: [pathParam("sku")],
        responses: { 200: { description: "ok", content: json(ref("Product")) } },
      },
    },
    "/categories/{categorySlug}": {
      get: {
        operationId: "getCategory",
        parameters: [pathParam("categorySlug")],
        responses: { 200: { description: "ok", content: json(ref("Category")) } },
      },
    },
  },
  components: {
    schemas: {
      User: { type: "object", properties: { uuid: { type: "string" }, email: { type: "string" } } },
      Post: { type: "object", properties: { id: { type: "integer" }, title: { type: "string" } } },
      Product: {
        type: "object",
        properties: { sku: { type: "string" }, title: { type: "string" } },
      },
      Category: {
        type: "object",
        properties: { slug: { type: "string" }, label: { type: "string" } },
      },
    },
  },
};

describe("graph inference — id fields and path-param links", () => {
  const ir = inferResourceGraph(fromOpenApi(spec));
  const kind = (n: string) => ir.resources.kinds.find((k) => k.name === n);
  const param = (opId: string, name: string) =>
    ir.operations.find((o) => o.id === opId)?.pathParams.find((p) => p.name === name);

  it("sees through { data } envelopes to find the entity and its id field", () => {
    expect(kind("User")?.schemaId).toBe("#/components/schemas/User");
    expect(kind("User")?.idField).toBe("uuid");
  });

  it("derives id fields from path-param names", () => {
    expect(kind("Product")?.idField).toBe("sku");
    expect(kind("Category")?.idField).toBe("slug");
    expect(kind("Post")?.idField).toBe("id");
  });

  it("tags every path param with the resource whose id it carries", () => {
    expect(param("getUser", "userId")).toMatchObject({
      resourceKind: "User",
      resourceField: "uuid",
    });
    expect(param("getPost", "userId")).toMatchObject({ resourceKind: "User" });
    expect(param("getPost", "postId")).toMatchObject({ resourceKind: "Post", resourceField: "id" });
    expect(param("getProduct", "sku")).toMatchObject({
      resourceKind: "Product",
      resourceField: "sku",
    });
    expect(param("getCategory", "categorySlug")).toMatchObject({
      resourceKind: "Category",
      resourceField: "slug",
    });
  });
});
