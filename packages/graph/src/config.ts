import type { IR } from "@loadam/core";
import { addBodyRef, bodyProperties } from "./body-refs.js";

/**
 * User corrections for what loadam infers, from `loadam.config.json`:
 *
 *   {
 *     "resources":  { "Product": { "idField": "sku" } },
 *     "refs":       { "Transfer.from": "Account", "createOrder.buyer": "Customer" },
 *     "pathParams": { "acct": "Account" }
 *   }
 *
 * `refs` keys are `<ResourceKind or operationId>.<bodyField>`. Path-param
 * overrides apply to every operation using that param name.
 */
export interface LoadamConfig {
  resources?: Record<string, { idField?: string }>;
  refs?: Record<string, string>;
  pathParams?: Record<string, string>;
}

export class ConfigError extends Error {}

/** Apply a config to an IR that already went through inferResourceGraph. Mutates and returns it. */
export function applyConfig(ir: IR, config: LoadamConfig): IR {
  const kinds = new Map(ir.resources.kinds.map((k) => [k.name, k]));
  const known = () => [...kinds.keys()].sort().join(", ");
  const kindNamed = (name: string, where: string) => {
    const kind =
      kinds.get(name) ??
      [...kinds.values()].find((k) => k.name.toLowerCase() === name.toLowerCase());
    if (!kind) throw new ConfigError(`${where}: unknown resource "${name}". Known: ${known()}`);
    return kind;
  };

  for (const [name, override] of Object.entries(config.resources ?? {})) {
    const kind = kindNamed(name, `resources.${name}`);
    if (override.idField) {
      kind.idField = override.idField;
      for (const op of ir.operations) {
        for (const p of op.pathParams)
          if (p.resourceKind === kind.name) p.resourceField = override.idField;
      }
    }
  }

  for (const [param, kindName] of Object.entries(config.pathParams ?? {})) {
    const kind = kindNamed(kindName, `pathParams.${param}`);
    let used = false;
    for (const op of ir.operations) {
      for (const p of op.pathParams) {
        if (p.name !== param) continue;
        p.resourceKind = kind.name;
        p.resourceField = kind.idField;
        used = true;
      }
    }
    if (!used)
      throw new ConfigError(`pathParams.${param}: no operation has a path param named "${param}"`);
  }

  for (const [key, kindName] of Object.entries(config.refs ?? {})) {
    const dot = key.lastIndexOf(".");
    if (dot <= 0)
      throw new ConfigError(`refs.${key}: expected "<Resource or operationId>.<field>"`);
    const owner = key.slice(0, dot);
    const field = key.slice(dot + 1);
    const kind = kindNamed(kindName, `refs.${key}`);
    const ops = ir.operations.filter(
      (o) => o.id === owner || o.resourceKind?.toLowerCase() === owner.toLowerCase(),
    );
    const withField = ops.filter(
      (o) =>
        o.body &&
        Object.values(o.body.contentTypes).some((m) => field in bodyProperties(ir, m.schema)),
    );
    if (withField.length === 0) {
      throw new ConfigError(`refs.${key}: no operation of "${owner}" has a body field "${field}"`);
    }
    for (const op of withField) {
      op.consumes = (op.consumes ?? []).filter((c) => c.field !== field);
      addBodyRef(op, { field, kind: kind.name, via: "config" }, ir.resources.edges);
    }
  }
  return ir;
}
