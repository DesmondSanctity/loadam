import { fromOpenApi } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { inferResourceGraph, toEntityName } from "../src/index.js";

const json = (schema: unknown) => ({ "application/json": { schema } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const arrayOf = (name: string) => json({ type: "array", items: ref(name) });
const id = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
const ok = (content?: unknown) => ({ 200: { description: "ok", ...(content ? { content } : {}) } });

// Shapes from Swagger Petstore v3 plus a few controls.
// biome-ignore lint/suspicious/noExplicitAny: test fixture
const spec: any = {
  openapi: "3.0.3",
  info: { title: "t", version: "1" },
  paths: {
    "/pet": { post: { operationId: "addPet", responses: ok(json(ref("Pet"))) } },
    "/pet/{petId}": {
      get: { operationId: "getPet", parameters: [id("petId")], responses: ok(json(ref("Pet"))) },
    },
    "/pet/findByStatus": { get: { operationId: "findByStatus", responses: ok(arrayOf("Pet")) } },
    "/pet/findByTags": { get: { operationId: "findByTags", responses: ok(arrayOf("Pet")) } },
    "/pet/{petId}/uploadImage": {
      post: { operationId: "uploadImage", parameters: [id("petId")], responses: ok() },
    },
    "/user": { post: { operationId: "createUser", responses: ok() } },
    "/user/login": { get: { operationId: "login", responses: ok() } },
    "/user/me": { get: { operationId: "me", responses: ok(json(ref("Pet"))) } },
    "/store/inventory": { get: { operationId: "inventory", responses: ok() } },
    "/authors/{authorId}": {
      get: { operationId: "getAuthor", parameters: [id("authorId")], responses: ok() },
    },
    "/authors/{authorId}/posts": {
      get: {
        operationId: "listPosts",
        parameters: [id("authorId")],
        responses: ok(arrayOf("Pet")),
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: "object",
        properties: { id: { type: "integer" }, tags: { type: "array", items: { type: "string" } } },
      },
    },
  },
};

describe("graph inference — action URLs", () => {
  const ir = inferResourceGraph(fromOpenApi(spec));
  const op = (id: string) => ir.operations.find((o) => o.id === id);

  it("treats GET actions returning arrays as lists of the parent resource", () => {
    expect(op("findByStatus")).toMatchObject({ resourceKind: "Pet", resourceAction: "list" });
    expect(op("findByTags")).toMatchObject({ resourceKind: "Pet", resourceAction: "list" });
  });

  it("attaches other actions to the resource they act on", () => {
    expect(op("uploadImage")).toMatchObject({ resourceKind: "Pet", resourceAction: "action" });
    expect(op("login")).toMatchObject({ resourceKind: "User", resourceAction: "action" });
    // Returns a single entity (with an array field) — not a list.
    expect(op("me")).toMatchObject({ resourceKind: "User", resourceAction: "action" });
  });

  it("does not invent resources named after actions", () => {
    const names = ir.resources.kinds.map((k) => k.name);
    expect(names).not.toContain("Findbystatus");
    expect(names).not.toContain("Login");
    expect(names).not.toContain("Uploadimage");
  });

  it("leaves real collections alone", () => {
    expect(op("listPosts")).toMatchObject({ resourceKind: "Post", resourceAction: "list" });
    // /store is not an endpoint, so /store/inventory is its own thing.
    expect(op("inventory")?.resourceKind).toBe("Inventory");
  });
});

describe("toEntityName — compounds", () => {
  it("singularizes only the last word", () => {
    expect(toEntityName("pokemon-species")).toBe("PokemonSpecies");
    expect(toEntityName("user_groups")).toBe("UserGroup");
    expect(toEntityName("berry-firmnesses")).toBe("BerryFirmness");
  });
});
