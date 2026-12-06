import type { IR, Operation, Param } from "@loadam/core";
import type { ProbeResult } from "./diff.js";
import type { SignableRequest } from "./sign.js";

export interface ProbeOptions {
  baseUrl: string;
  /** Authorization headers to send with every request. */
  headers?: Record<string, string>;
  /** Query params to add to every request (e.g. `api_key` for query-string auth). */
  query?: Record<string, string>;
  /** Per-request timeout in ms. Default 5000. */
  timeoutMs?: number;
  /** When true, only probe GET/HEAD/OPTIONS operations. Default true. */
  safeOnly?: boolean;
  /** Path-param values keyed by param name. These win over discovered ids. */
  pathParams?: Record<string, string | number>;
  /** fetch to use, e.g. one that presents a client certificate. Default: global fetch. */
  fetch?: typeof fetch;
  /** Signs each request once its URL is final (HMAC, SigV4). */
  sign?: (req: SignableRequest) => void;
}

/**
 * Probe a live API. Single request per op, safe-only by default — drift is
 * about the *spec*, not load. Mutating ops are skipped unless explicitly
 * opted into via `safeOnly: false` because we don't want a doc-check tool
 * deleting data in a "staging" environment that turned out to be prod.
 *
 * Path params are filled with real ids the API itself returned: ops are
 * probed in rounds, and every successful response (list or single) is mined
 * for ids of its resource kind. `/authors` yields author ids, which unlock
 * `/authors/{authorId}` and `/authors/{authorId}/posts`, which yield post
 * ids, and so on. Explicit `pathParams` always win. Ops whose params never
 * resolve are skipped with the reason.
 */
export async function probeOperations(
  ir: IR,
  opts: ProbeOptions,
): Promise<{
  probes: ProbeResult[];
  skipped: { operationId: string; reason: string }[];
}> {
  const probes: ProbeResult[] = [];
  const skipped: { operationId: string; reason: string }[] = [];
  const safeOnly = opts.safeOnly ?? true;
  const timeout = opts.timeoutMs ?? 5000;
  const overrides = opts.pathParams ?? {};
  const ids = new IdPool();
  const idFields = new Map(ir.resources.kinds.map((k) => [k.name, k.idField]));

  let pending: Operation[] = [];
  for (const op of ir.operations) {
    if (safeOnly && !isSafeMethod(op.method)) {
      skipped.push({ operationId: op.id, reason: `mutating ${op.method} skipped (safe-only)` });
    } else {
      pending.push(op);
    }
  }
  // Fewest path params first: collections before items, parents before children.
  pending.sort((a, b) => requiredPathParams(a).length - requiredPathParams(b).length);

  while (pending.length > 0) {
    const ready: { op: Operation; values: Record<string, string | number> }[] = [];
    const waiting: Operation[] = [];
    for (const op of pending) {
      const values = resolvePathParams(op, overrides, ids);
      if (values) ready.push({ op, values });
      else waiting.push(op);
    }
    if (ready.length === 0) {
      for (const op of waiting) {
        const missing = requiredPathParams(op)
          .filter(
            (p) => overrides[p.name] === undefined && !(p.resourceKind && ids.has(p.resourceKind)),
          )
          .map((p) => p.name);
        skipped.push({
          operationId: op.id,
          reason: `no value for path param ${missing.join(", ")} (none discovered; pass --path-param)`,
        });
      }
      break;
    }

    for (const { op, values } of ready) {
      const url = buildUrl(opts.baseUrl, op, values, [
        ...requiredQuery(ir, op),
        ...Object.entries(opts.query ?? {}),
      ]);
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeout);
        const req = { method: op.method, url, headers: { ...(opts.headers ?? {}) } };
        opts.sign?.(req);
        const resp = await (opts.fetch ?? fetch)(url, {
          method: op.method,
          headers: req.headers,
          signal: ac.signal,
        });
        clearTimeout(timer);
        const ct = resp.headers.get("content-type") ?? undefined;
        const body = await readBody(resp, ct);
        probes.push({
          operationId: op.id,
          status: resp.status,
          contentType: ct ? ct.split(";")[0]!.trim() : undefined,
          body,
        });
        if (resp.ok && op.resourceKind) {
          ids.harvest(op.resourceKind, body, idFields.get(op.resourceKind));
        }
      } catch (err) {
        skipped.push({
          operationId: op.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    pending = waiting;
  }

  return { probes, skipped };
}

function isSafeMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

function requiredPathParams(op: Operation): Param[] {
  return op.pathParams.filter((p) => p.required);
}

function resolvePathParams(
  op: Operation,
  overrides: Record<string, string | number>,
  ids: IdPool,
): Record<string, string | number> | undefined {
  const values: Record<string, string | number> = {};
  for (const p of op.pathParams) {
    const v = overrides[p.name] ?? (p.resourceKind ? ids.first(p.resourceKind) : undefined);
    if (v === undefined) {
      if (p.required) return undefined;
      continue;
    }
    values[p.name] = v;
  }
  return values;
}

/** Ids seen in responses, by resource kind, in discovery order. */
export class IdPool {
  private readonly byKind = new Map<string, (string | number)[]>();

  has(kind: string): boolean {
    return (this.byKind.get(kind)?.length ?? 0) > 0;
  }

  first(kind: string): string | number | undefined {
    return this.byKind.get(kind)?.[0];
  }

  /** Pull ids out of a list or single-entity response, through `{ data }`-style envelopes. */
  harvest(kind: string, body: unknown, idField?: string): void {
    const fields = [idField, "id", "uuid"].filter((f): f is string => !!f);
    const scalar = (v: unknown): v is string | number =>
      (typeof v === "string" && v !== "") || typeof v === "number";
    const idOf = (obj: unknown): string | number | undefined => {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
      const rec = obj as Record<string, unknown>;
      for (const f of fields) {
        if (scalar(rec[f])) return rec[f] as string | number;
      }
      // Hypermedia: { name, url: ".../ability/1/" } — the self link carries the id.
      for (const f of ["url", "href", "self"]) {
        const v = rec[f];
        if (typeof v === "string") {
          const seg = lastSegment(v);
          if (seg !== undefined) return seg;
        }
      }
      for (const f of ["name", "slug"]) {
        if (scalar(rec[f])) return rec[f] as string | number;
      }
      return undefined;
    };

    let entities: unknown[] = [];
    if (Array.isArray(body)) entities = body;
    else if (idOf(body) !== undefined) entities = [body];
    else if (body && typeof body === "object") {
      const values = Object.values(body as Record<string, unknown>);
      const arr = values.find(Array.isArray);
      if (arr) entities = arr as unknown[];
      else {
        const inner = values.find((v) => idOf(v) !== undefined);
        if (inner) entities = [inner];
      }
    }

    const list = this.byKind.get(kind) ?? [];
    for (const e of entities) {
      const id = idOf(e);
      if (id !== undefined && !list.includes(id)) list.push(id);
    }
    if (list.length > 0) this.byKind.set(kind, list);
  }
}

/** Last path segment of a URL: "https://x/api/ability/1/" → "1". */
function lastSegment(url: string): string | undefined {
  const segs = url.split(/[?#]/)[0]!.split("/").filter(Boolean);
  return segs.length > 1 ? decodeURIComponent(segs[segs.length - 1]!) : undefined;
}

function buildUrl(
  base: string,
  op: Operation,
  values: Record<string, string | number>,
  query: [string, string][],
): string {
  let path = op.path;
  for (const [name, v] of Object.entries(values)) {
    path = path.split(`{${name}}`).join(encodeURIComponent(String(v)));
  }
  const qs = query.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  return base.replace(/\/$/, "") + path + (qs ? `?${qs}` : "");
}

/**
 * A plausible value for every required query param, taken from the spec:
 * example → default → first enum value → a type-appropriate placeholder.
 * Arrays repeat the key (form + explode, OpenAPI's default).
 */
export function requiredQuery(ir: IR, op: Operation): [string, string][] {
  const out: [string, string][] = [];
  for (const p of op.queryParams) {
    if (!p.required) continue;
    const v = sampleValue(ir, p);
    for (const one of Array.isArray(v) ? v : [v]) out.push([p.name, String(one)]);
  }
  return out;
}

type JsonSchemaLite = {
  type?: string;
  default?: unknown;
  example?: unknown;
  enum?: unknown[];
  items?: JsonSchemaLite;
  format?: string;
  $ref?: string;
};

function sampleValue(ir: IR, p: Param): unknown {
  if (p.examples && p.examples.length > 0) return p.examples[0];
  const s = resolveSchema(ir, p.schema);
  return fromSchema(ir, s);
}

function resolveSchema(ir: IR, schema: unknown): JsonSchemaLite {
  if (typeof schema === "string") return (ir.schemas[schema]?.jsonSchema ?? {}) as JsonSchemaLite;
  const js = (
    schema && typeof schema === "object" && "jsonSchema" in schema
      ? (schema as { jsonSchema: unknown }).jsonSchema
      : schema
  ) as JsonSchemaLite | undefined;
  if (js?.$ref) return (ir.schemas[js.$ref]?.jsonSchema ?? {}) as JsonSchemaLite;
  return js ?? {};
}

function fromSchema(ir: IR, s: JsonSchemaLite): unknown {
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (s.enum && s.enum.length > 0) return s.enum[0];
  switch (s.type) {
    case "array":
      return [fromSchema(ir, resolveSchema(ir, s.items ?? {}))];
    case "integer":
    case "number":
      return 1;
    case "boolean":
      return true;
    default:
      return s.format === "date"
        ? "2024-01-01"
        : s.format === "date-time"
          ? "2024-01-01T00:00:00Z"
          : "test";
  }
}

async function readBody(resp: Response, ct: string | undefined): Promise<unknown> {
  const text = await resp.text();
  if (!text) return undefined;
  if (ct?.includes("json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}
