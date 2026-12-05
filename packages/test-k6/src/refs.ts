import type { IR, SchemaRefOrInline } from "@loadam/core";
import { pickContentType } from "./sequence.js";

/** Per resource kind: the field holding its id, and that field's JSON type. */
export type IdFieldMap = Record<string, { field: string; type?: string }>;

/** Per operation id: body field name → resource kind it references. */
export type BodyRefMap = Record<string, Record<string, string>>;

type JsonObject = { properties?: Record<string, unknown>; $ref?: string; type?: string };

function resolve(ir: IR, schema: SchemaRefOrInline | unknown): JsonObject | undefined {
  if (typeof schema === "string") return ir.schemas[schema]?.jsonSchema as JsonObject | undefined;
  if (!schema || typeof schema !== "object") return undefined;
  const js = ("jsonSchema" in schema ? (schema as { jsonSchema: unknown }).jsonSchema : schema) as
    | JsonObject
    | undefined;
  if (js && typeof js.$ref === "string") return ir.schemas[js.$ref]?.jsonSchema as JsonObject;
  return js;
}

export function buildIdFields(ir: IR): IdFieldMap {
  const out: IdFieldMap = {};
  for (const kind of ir.resources.kinds) {
    const schema = kind.schemaId ? resolve(ir, kind.schemaId) : undefined;
    const prop = schema?.properties?.[kind.idField] as JsonObject | undefined;
    out[kind.name] = { field: kind.idField, type: prop?.type };
  }
  return out;
}

/**
 * Body fields that carry another resource's id, as inferred by @loadam/graph
 * (names, descriptions, `x-loadam-ref`) or declared in loadam.config.json.
 * They are recorded on `op.consumes` alongside path-param parents; only the
 * ones that are actual body properties belong here.
 */
export function buildBodyRefs(ir: IR): BodyRefMap {
  const out: BodyRefMap = {};
  for (const op of ir.operations) {
    if (!op.body || !op.consumes?.length) continue;
    const ct = pickContentType(op.body);
    const media = ct ? op.body.contentTypes[ct] : undefined;
    const props = media ? resolve(ir, media.schema)?.properties : undefined;
    if (!props) continue;
    const refs: Record<string, string> = {};
    for (const c of op.consumes) {
      if (c.field && c.field in props) refs[c.field] = c.kind;
    }
    if (Object.keys(refs).length > 0) out[op.id] = refs;
  }
  return out;
}

/** multipart/form-data fields that carry file content (`format: binary|base64`). */
export function binaryFields(ir: IR, schema: SchemaRefOrInline | undefined): string[] {
  const props = schema ? resolve(ir, schema)?.properties : undefined;
  if (!props) return [];
  return Object.entries(props)
    .filter(([, v]) => {
      const f = (v as { format?: string } | undefined)?.format;
      return f === "binary" || f === "base64";
    })
    .map(([k]) => k);
}
