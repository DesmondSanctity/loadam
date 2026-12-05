import { fromOpenApi } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { ConfigError, applyConfig, inferResourceGraph } from "../src/index.js";

const json = (schema: unknown) => ({ "application/json": { schema } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const id = (name: string) => ({ name, in: "path", required: true, schema: { type: "integer" } });

function crud(collection: string, schema: string) {
  return {
    [`/${collection}`]: {
      get: {
        operationId: `list_${collection}`,
        responses: {
          200: { description: "ok", content: json({ type: "array", items: ref(schema) }) },
        },
      },
      post: {
        operationId: `create_${collection}`,
        requestBody: { content: json(ref(`New${schema}`)) },
        responses: { 201: { description: "ok", content: json(ref(schema)) } },
      },
    },
    [`/${collection}/{${collection}Id}`]: {
      get: {
        operationId: `get_${collection}`,
        parameters: [id(`${collection}Id`)],
        responses: { 200: { description: "ok", content: json(ref(schema)) } },
      },
    },
  };
}

const withId = (props: Record<string, unknown>) => ({
  type: "object",
  properties: { id: { type: "integer" }, ...props },
});

// biome-ignore lint/suspicious/noExplicitAny: test fixture
const spec: any = {
  openapi: "3.0.3",
  info: { title: "t", version: "1" },
  paths: {
    ...crud("customers", "Customer"),
    ...crud("orders", "Order"),
    ...crud("accounts", "Account"),
    ...crud("transfers", "Transfer"),
  },
  components: {
    schemas: {
      Customer: withId({ name: { type: "string" } }),
      NewCustomer: { type: "object", properties: { name: { type: "string" } } },
      Order: withId({}),
      NewOrder: {
        type: "object",
        properties: {
          buyer: { type: "integer", description: "The customer placing the order" },
          customer_id: { type: "integer" },
          account: { type: "integer" },
          seller: { type: "integer", "x-loadam-ref": "Customer" },
          note: { type: "string", description: "Free text; mentions nothing" },
          shipTo: ref("Customer"),
        },
      },
      Account: withId({}),
      NewAccount: { type: "object", properties: { owner: { type: "string" } } },
      Transfer: withId({}),
      NewTransfer: {
        type: "object",
        properties: { from: { type: "integer" }, to: { type: "integer" } },
      },
    },
  },
};

const build = () => inferResourceGraph(fromOpenApi(structuredClone(spec)));
const refsOf = (ir: ReturnType<typeof build>, opId: string) =>
  Object.fromEntries(
    (ir.operations.find((o) => o.id === opId)?.consumes ?? []).map((c) => [c.field, c.kind]),
  );

describe("body references", () => {
  it("detects refs by name, resource name, description and x-loadam-ref", () => {
    expect(refsOf(build(), "create_orders")).toEqual({
      buyer: "Customer",
      customer_id: "Customer",
      account: "Account",
      seller: "Customer",
    });
  });

  it("adds dependency edges so referenced resources are created first", () => {
    const edge = build().resources.edges.find((e) => e.from === "Order" && e.via.param === "buyer");
    expect(edge?.to).toBe("Customer");
  });

  it("does not guess when nothing points at a resource", () => {
    expect(refsOf(build(), "create_transfers")).toEqual({});
  });
});

describe("applyConfig", () => {
  it("adds refs, overrides id fields and path params", () => {
    const ir = applyConfig(build(), {
      refs: { "Transfer.from": "Account", "create_transfers.to": "account" },
      resources: { Customer: { idField: "name" } },
      pathParams: { ordersId: "Customer" },
    });
    expect(refsOf(ir, "create_transfers")).toEqual({ from: "Account", to: "Account" });
    expect(ir.resources.kinds.find((k) => k.name === "Customer")?.idField).toBe("name");
    const p = ir.operations.find((o) => o.id === "get_orders")?.pathParams[0];
    expect(p).toMatchObject({ resourceKind: "Customer", resourceField: "name" });
  });

  it("explains mistakes instead of ignoring them", () => {
    expect(() => applyConfig(build(), { refs: { "Transfer.from": "Acount" } })).toThrow(
      /unknown resource "Acount"\. Known: Account, Customer, Order, Transfer/,
    );
    expect(() => applyConfig(build(), { refs: { "Transfer.amount": "Account" } })).toThrow(
      /no operation of "Transfer" has a body field "amount"/,
    );
    expect(() => applyConfig(build(), { pathParams: { nope: "Account" } })).toThrow(ConfigError);
  });
});
