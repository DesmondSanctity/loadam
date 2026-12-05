import type { IR, Operation, ResponseDef } from "@loadam/core";

/**
 * OpenAPI `links` synthesized from loadam's resource graph, so Schemathesis'
 * stateful tests chain real calls: `createPet` → `getPet(petId = $response.body#/id)`
 * instead of fuzzing random ids into 404s.
 *
 * Returns operationId → status → links object, ready to merge into the spec.
 */
export type LinkMap = Record<string, Record<string, Record<string, LinkObject>>>;

export interface LinkObject {
  operationId: string;
  parameters: Record<string, string>;
  description: string;
}

type Js = {
  type?: string;
  properties?: Record<string, Js>;
  items?: Js;
  $ref?: string;
};

export function buildLinks(ir: IR): LinkMap {
  const out: LinkMap = {};
  const deref = (s: unknown): Js | undefined => {
    if (typeof s === "string") return ir.schemas[s]?.jsonSchema as Js | undefined;
    if (!s || typeof s !== "object") return undefined;
    const js = ("jsonSchema" in s ? (s as { jsonSchema: unknown }).jsonSchema : s) as Js;
    return js?.$ref ? (ir.schemas[js.$ref]?.jsonSchema as Js | undefined) : js;
  };

  // JSON pointer to the id in a single-entity / list response, or undefined.
  const entityPointer = (schema: Js | undefined, idField: string): string | undefined => {
    if (!schema) return undefined;
    if (schema.properties && idField in schema.properties) return `/${esc(idField)}`;
    const env = Object.entries(schema.properties ?? {}).filter(([, v]) => {
      const inner = deref(v);
      return !!inner?.properties && idField in inner.properties;
    });
    return env.length === 1 ? `/${esc(env[0]![0])}/${esc(idField)}` : undefined;
  };
  const listPointer = (schema: Js | undefined, idField: string): string | undefined => {
    if (!schema) return undefined;
    if (schema.type === "array") {
      const p = entityPointer(deref(schema.items), idField);
      return p ? `/0${p}` : undefined;
    }
    const arrays = Object.entries(schema.properties ?? {}).filter(
      ([, v]) => deref(v)?.type === "array",
    );
    if (arrays.length !== 1) return undefined;
    const p = entityPointer(deref(deref(arrays[0]![1])?.items), idField);
    return p ? `/${esc(arrays[0]![0])}/0${p}` : undefined;
  };

  for (const kind of ir.resources.kinds) {
    const sources: { op: Operation; res: ResponseDef; pointer: string }[] = [];
    for (const opId of [...kind.createOps, ...kind.listOps]) {
      const op = ir.operations.find((o) => o.id === opId);
      const res = op && successResponse(op);
      const media = res && jsonMedia(res);
      if (!op || !res || !media) continue;
      const schema = deref(media.schema);
      const pointer =
        op.resourceAction === "list"
          ? listPointer(schema, kind.idField)
          : entityPointer(schema, kind.idField);
      if (pointer) sources.push({ op, res, pointer });
    }

    const targets = ir.operations.filter((o) =>
      o.pathParams.some((p) => p.resourceKind === kind.name),
    );
    const addLink = (
      source: Operation,
      status: number | "default",
      target: Operation,
      parameters: Record<string, string>,
      why: string,
    ) => {
      out[source.id] ??= {};
      const byStatus = out[source.id] as Record<string, Record<string, LinkObject>>;
      byStatus[String(status)] ??= {};
      (byStatus[String(status)] as Record<string, LinkObject>)[`loadam_${target.id}`] = {
        operationId: target.id,
        parameters,
        description: `${why} (inferred by loadam)`,
      };
    };

    // create / list → item operations, with the id from the response body.
    for (const { op: source, res, pointer } of sources) {
      for (const target of targets) {
        if (target.id === source.id) continue;
        const parameters: Record<string, string> = {};
        let complete = true;
        for (const p of target.pathParams) {
          if (p.resourceKind === kind.name) parameters[p.name] = `$response.body#${pointer}`;
          else if (source.pathParams.some((sp) => sp.name === p.name))
            parameters[p.name] = `$request.path.${p.name}`;
          else if (p.required) complete = false;
        }
        if (complete)
          addLink(source, res.status, target, parameters, `${kind.name} id from ${source.id}`);
      }
    }

    // item operation → its siblings on the same id (e.g. DELETE → GET), so
    // stateful tests can see a resource served after it was deleted.
    const itemOps = targets.filter(
      (o) =>
        o.resourceKind === kind.name &&
        ["read", "update", "delete"].includes(o.resourceAction ?? ""),
    );
    for (const source of itemOps) {
      const res = successResponse(source);
      if (!res) continue;
      for (const target of targets) {
        if (target.id === source.id) continue;
        if (!target.pathParams.every((p) => source.pathParams.some((sp) => sp.name === p.name)))
          continue;
        const parameters = Object.fromEntries(
          target.pathParams.map((p) => [p.name, `$request.path.${p.name}`]),
        );
        addLink(source, res.status, target, parameters, `same ${kind.name} as ${source.id}`);
      }
    }
  }
  return out;
}

function successResponse(op: Operation): ResponseDef | undefined {
  return op.responses
    .filter((r) => typeof r.status === "number" && r.status >= 200 && r.status < 300)
    .sort((a, b) => (a.status as number) - (b.status as number))[0];
}

function jsonMedia(res: ResponseDef) {
  const entry = Object.entries(res.contentTypes ?? {}).find(([k]) => k.includes("json"));
  return entry?.[1];
}

function esc(s: string): string {
  return s.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * Merge links into a parsed OpenAPI document (mutates). Existing links win;
 * operations are found by operationId, or by loadam's generated id.
 */
export function injectLinks(doc: Record<string, unknown>, ir: IR, links: LinkMap): number {
  const paths = (doc.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
  let added = 0;
  for (const [opId, byStatus] of Object.entries(links)) {
    const op = ir.operations.find((o) => o.id === opId);
    if (!op) continue;
    const node = paths[op.path]?.[op.method.toLowerCase()];
    if (!node) continue;
    // Targets must be addressable by operationId in the copied spec.
    const responses = (node.responses ?? {}) as Record<string, Record<string, unknown>>;
    for (const [status, l] of Object.entries(byStatus)) {
      const r = responses[status];
      if (!r || "$ref" in r) continue;
      const existing = (r.links ?? {}) as Record<string, unknown>;
      for (const [name, link] of Object.entries(l)) {
        if (name in existing) continue;
        existing[name] = link;
        added++;
      }
      r.links = existing;
    }
  }
  // Make sure every operation carries the id the links point at.
  for (const op of ir.operations) {
    const node = paths[op.path]?.[op.method.toLowerCase()];
    if (node && !node.operationId) node.operationId = op.id;
  }
  return added;
}
