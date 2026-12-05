import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fromOpenApi } from "@loadam/core";
import { inferResourceGraph } from "@loadam/graph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IdPool, probeOperations } from "../src/probe.js";

const p = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
const ok = { 200: { description: "ok" }, 404: { description: "nf" } };

// biome-ignore lint/suspicious/noExplicitAny: test fixture
const spec: any = {
  openapi: "3.0.3",
  info: { title: "t", version: "1" },
  paths: {
    "/authors": { get: { operationId: "listAuthors", responses: ok } },
    "/authors/{authorId}": {
      get: { operationId: "getAuthor", parameters: [p("authorId")], responses: ok },
    },
    "/authors/{authorId}/posts": {
      get: { operationId: "listPosts", parameters: [p("authorId")], responses: ok },
    },
    "/authors/{authorId}/posts/{postId}": {
      get: { operationId: "getPost", parameters: [p("authorId"), p("postId")], responses: ok },
    },
    "/tags/{tagId}": { get: { operationId: "getTag", parameters: [p("tagId")], responses: ok } },
    "/widgets": { post: { operationId: "createWidget", responses: { 201: { description: "c" } } } },
    "/pets/search": {
      get: {
        operationId: "searchPets",
        parameters: [
          {
            name: "status",
            in: "query",
            required: true,
            schema: { type: "string", enum: ["available", "sold"] },
          },
          {
            name: "tags",
            in: "query",
            required: true,
            schema: { type: "array", items: { type: "string", example: "cute" } },
          },
          { name: "page", in: "query", required: false, schema: { type: "integer" } },
        ],
        responses: ok,
      },
    },
  },
};

const seen: string[] = [];
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = req.url ?? "";
    if (url === "/authors") return send(200, { data: [{ id: "a1" }, { id: "a2" }], total: 2 });
    if (url === "/authors/a1") return send(200, { data: { id: "a1" } });
    if (url === "/authors/a1/posts") return send(200, [{ id: 7 }]);
    if (url === "/authors/a1/posts/7") return send(200, { id: 7 });
    if (url === "/tags/t9") return send(200, { id: "t9" });
    return send(404, { error: "nf" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("probeOperations — id discovery", () => {
  it("chains ids from list responses into item and nested endpoints", async () => {
    seen.length = 0;
    const ir = inferResourceGraph(fromOpenApi(spec));
    const { probes, skipped } = await probeOperations(ir, { baseUrl });
    expect(probes.map((x) => [x.operationId, x.status])).toEqual(
      expect.arrayContaining([
        ["listAuthors", 200],
        ["getAuthor", 200],
        ["listPosts", 200],
        ["getPost", 200],
      ]),
    );
    expect(seen).toContain("GET /authors/a1/posts/7");
    expect(seen.some((s) => s.startsWith("POST"))).toBe(false);
    expect(skipped).toEqual(
      expect.arrayContaining([
        { operationId: "createWidget", reason: "mutating POST skipped (safe-only)" },
        expect.objectContaining({
          operationId: "getTag",
          reason: expect.stringContaining("tagId"),
        }),
      ]),
    );
  });

  it("sends required query params using spec defaults, examples and enums", async () => {
    seen.length = 0;
    const ir = inferResourceGraph(fromOpenApi(spec));
    await probeOperations(ir, { baseUrl });
    expect(seen).toContain("GET /pets/search?status=available&tags=cute");
  });

  it("lets explicit --path-param values win", async () => {
    seen.length = 0;
    const ir = inferResourceGraph(fromOpenApi(spec));
    const { probes } = await probeOperations(ir, {
      baseUrl,
      pathParams: { tagId: "t9", authorId: "a2" },
    });
    expect(probes.find((x) => x.operationId === "getTag")?.status).toBe(200);
    expect(seen).toContain("GET /authors/a2");
  });
});

describe("IdPool.harvest", () => {
  it("reads bare arrays, envelopes, single entities and custom id fields", () => {
    const pool = new IdPool();
    pool.harvest("A", [{ id: 1 }, { id: 2 }]);
    pool.harvest("B", { data: [{ uuid: "u1" }] });
    pool.harvest("C", { data: { id: "c1" } });
    pool.harvest("D", [{ sku: "s1" }], "sku");
    pool.harvest("E", "id,title\n1,x");
    pool.harvest("F", {
      count: 1,
      results: [{ name: "stench", url: "https://x/api/v2/ability/1/" }],
    });
    pool.harvest("G", [{ name: "only-a-name" }]);
    expect(pool.first("A")).toBe(1);
    expect(pool.first("B")).toBe("u1");
    expect(pool.first("C")).toBe("c1");
    expect(pool.first("D")).toBe("s1");
    expect(pool.has("E")).toBe(false);
    expect(pool.first("F")).toBe("1");
    expect(pool.first("G")).toBe("only-a-name");
  });
});
