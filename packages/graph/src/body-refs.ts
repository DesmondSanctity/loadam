import type { IR, Operation, ResourceEdge, ResourceKind, SchemaRefOrInline } from "@loadam/core";

/**
 * Body fields that carry another resource's id, e.g. `comment.postId` → Post.
 * Recorded on `op.consumes` as `{ kind, field }` so every generator (k6,
 * contract, drift) threads real ids into them.
 *
 * Signals, strongest first:
 *   1. `x-loadam-ref: "Customer"` on the property — an explicit spec hint
 *   2. the name: `postId`, `post_id`, `postUuid`, `postRef` → Post
 *   3. the name is the resource itself: `customer: 42` → Customer
 *   4. the description names exactly one other resource:
 *      `buyer: { description: "The customer placing the order" }` → Customer
 * Anything else can be declared in loadam.config.json (see applyConfig).
 */
export interface BodyRef {
  field: string;
  kind: string;
  /** Which signal matched (sets edge confidence). */
  via: "x-loadam-ref" | "name" | "description" | "config";
}

type Prop = {
  type?: string | string[];
  description?: string;
  title?: string;
  "x-loadam-ref"?: string;
  $ref?: string;
};

export function bodyProperties(ir: IR, schema: SchemaRefOrInline): Record<string, Prop> {
  const resolve = (
    s: unknown,
  ): { properties?: Record<string, Prop>; $ref?: string } | undefined => {
    if (typeof s === "string") return ir.schemas[s]?.jsonSchema as never;
    if (!s || typeof s !== "object") return undefined;
    const js = ("jsonSchema" in s ? (s as { jsonSchema: unknown }).jsonSchema : s) as {
      $ref?: string;
      properties?: Record<string, Prop>;
    };
    if (js?.$ref) return ir.schemas[js.$ref]?.jsonSchema as never;
    return js;
  };
  return resolve(schema)?.properties ?? {};
}

function isScalar(p: Prop): boolean {
  if (p.$ref) return false;
  const types = Array.isArray(p.type) ? p.type : [p.type];
  return types.some((t) => t === "string" || t === "integer" || t === "number");
}

export function detectBodyRef(
  field: string,
  prop: Prop,
  kinds: Map<string, ResourceKind>,
  ownKind: string | undefined,
): BodyRef | undefined {
  const byLower = new Map([...kinds.keys()].map((k) => [k.toLowerCase(), k]));

  const hint = prop["x-loadam-ref"];
  if (typeof hint === "string" && byLower.has(hint.toLowerCase())) {
    return { field, kind: byLower.get(hint.toLowerCase())!, via: "x-loadam-ref" };
  }
  if (!isScalar(prop)) return undefined;

  const m =
    field.match(/^([a-zA-Z][a-zA-Z0-9]*?)(Id|_id|ID|Uuid|_uuid|Ref|_ref)$/) ??
    field.match(/^([a-zA-Z][a-zA-Z0-9_]*)$/);
  if (m?.[1]) {
    const candidate = m[1].replace(/_/g, "").toLowerCase();
    const kind = byLower.get(candidate);
    // A bare `id` / `name` field never refers to another resource.
    if (kind && kind !== ownKind) return { field, kind, via: "name" };
  }

  const text = `${prop.description ?? ""} ${prop.title ?? ""}`.toLowerCase();
  if (text.trim()) {
    const mentioned = [...kinds.keys()].filter(
      (k) => k !== ownKind && new RegExp(`\\b${escapeRegExp(k.toLowerCase())}s?\\b`).test(text),
    );
    if (mentioned.length === 1) return { field, kind: mentioned[0]!, via: "description" };
  }
  return undefined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Record body refs on op.consumes and add dependency edges (child → referenced). */
export function inferBodyRefs(ir: IR, kinds: ResourceKind[], edges: ResourceEdge[]): void {
  const byName = new Map(kinds.map((k) => [k.name, k]));
  for (const op of ir.operations) {
    if (!op.body) continue;
    for (const media of Object.values(op.body.contentTypes)) {
      for (const [field, prop] of Object.entries(bodyProperties(ir, media.schema))) {
        const ref = detectBodyRef(field, prop, byName, op.resourceKind);
        if (ref) addBodyRef(op, ref, edges);
      }
    }
  }
}

export function addBodyRef(op: Operation, ref: BodyRef, edges: ResourceEdge[]): void {
  const consumes = op.consumes ?? [];
  if (!consumes.some((c) => c.kind === ref.kind && c.field === ref.field)) {
    consumes.push({ kind: ref.kind, field: ref.field });
  }
  op.consumes = consumes;
  if (op.resourceKind && op.resourceKind !== ref.kind) {
    edges.push({
      from: op.resourceKind,
      to: ref.kind,
      via: { operationId: op.id, param: ref.field },
      cardinality: "1:N",
      confidence: ref.via === "description" ? 0.6 : 0.8,
    });
  }
}
