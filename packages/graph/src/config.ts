import { type IR, mapOAuth2 } from "@loadam/core";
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
  auth?: AuthConfig;
  tls?: TlsConfig;
}

/**
 *   "tls": { "cert": "./client.pem", "key": "./client.key", "keyPassEnv": "TLS_KEY_PASS" }
 *
 * A client certificate for APIs that require mutual TLS. Paths resolve
 * against the config file. Read by the CLI, not applied to the IR.
 */
export interface TlsConfig {
  cert?: string;
  key?: string;
  keyPassEnv?: string;
}

/**
 *   "auth": {
 *     "login": {
 *       "operation": "login",                      // operationId, or "POST /auth/login"
 *       "body": { "email": "${API_USER}", "password": "${API_PASS}" },
 *       "token": "data.token",                     // omit for a cookie session
 *       "expiresIn": "data.expires_in",            // optional
 *       "use": "Authorization: Bearer {token}",    // or "query access_token={token}", "cookie sid={token}"
 *       "scheme": "bearerAuth"                     // the security scheme it stands in for
 *     },
 *     "oauth2": {
 *       "scheme": "oauth",                         // the OAuth2 / openIdConnect scheme
 *       "grant": "refresh_token",                  // client_credentials | password | refresh_token
 *       "tokenUrl": "https://idp.example.com/token", // default: the spec's
 *       "scopes": ["notes:read"],                  // default: the spec's
 *       "clientAuth": "basic"                      // body (default) | basic
 *     },
 *     "users": "./users.csv"                       // one user per VU (k6)
 *   }
 *
 * `"login": false` turns off login detection.
 */
export interface AuthConfig {
  login?: LoginConfig | false;
  oauth2?: OAuth2Config;
  users?: string;
}

export interface OAuth2Config {
  scheme?: string;
  grant: "client_credentials" | "password" | "refresh_token";
  tokenUrl?: string;
  scopes?: string[];
  clientAuth?: "body" | "basic";
}

export interface LoginConfig {
  operation: string;
  body: Record<string, string>;
  token?: string;
  expiresIn?: string;
  use?: string;
  scheme?: string;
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

  if (config.auth?.oauth2 !== undefined) applyOAuth2(ir, config.auth.oauth2);
  if (config.auth?.login !== undefined) applyLogin(ir, config.auth.login);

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

type Login = Extract<IR["auth"][number], { kind: "login" }>;

const OAUTH_KINDS = new Set(["oauth2_cc", "oauth2_password", "oauth2_refresh"]);
const GRANT_FLOW = {
  client_credentials: "clientCredentials",
  password: "password",
  refresh_token: "authorizationCode",
} as const;

/**
 * Choose the OAuth2 grant for a scheme, or set one up for a scheme loadam
 * couldn't map itself (openIdConnect, which names no token URL in the spec).
 */
function applyOAuth2(ir: IR, cfg: OAuth2Config): void {
  const where = "auth.oauth2";
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg))
    throw new ConfigError(`${where}: expected an object`);
  if (!(cfg.grant in GRANT_FLOW))
    throw new ConfigError(
      `${where}.grant: expected "client_credentials", "password" or "refresh_token"`,
    );
  if (cfg.clientAuth !== undefined && cfg.clientAuth !== "body" && cfg.clientAuth !== "basic")
    throw new ConfigError(`${where}.clientAuth: expected "body" or "basic"`);
  if (
    cfg.scopes !== undefined &&
    (!Array.isArray(cfg.scopes) || cfg.scopes.some((s) => typeof s !== "string"))
  )
    throw new ConfigError(`${where}.scopes: expected an array of strings`);
  if (cfg.tokenUrl !== undefined && (typeof cfg.tokenUrl !== "string" || !cfg.tokenUrl))
    throw new ConfigError(`${where}.tokenUrl: expected a URL`);

  // Schemes it can apply to: mapped OAuth2 profiles, and any scheme an
  // operation requires that loadam didn't map (e.g. openIdConnect).
  const mapped = ir.auth.filter((p) => OAUTH_KINDS.has(p.kind)).map((p) => p.id);
  const known = new Set(ir.auth.map((p) => p.id));
  const unmapped = new Set<string>();
  for (const op of ir.operations)
    for (const set of op.securityRequirements ?? [])
      for (const r of set) if (!known.has(r.profileId)) unmapped.add(r.profileId);
  const candidates = [...mapped, ...unmapped];
  const id =
    cfg.scheme ??
    (candidates.length === 1
      ? candidates[0]
      : (() => {
          throw new ConfigError(
            `${where}.scheme: say which scheme to use. ${candidates.length ? `Candidates: ${candidates.join(", ")}` : "The spec has no OAuth2 scheme."}`,
          );
        })());
  if (typeof id !== "string" || !candidates.includes(id))
    throw new ConfigError(
      `${where}.scheme: no OAuth2 scheme "${String(id)}". Candidates: ${candidates.join(", ") || "none"}`,
    );

  const current = ir.auth.find((p) => p.id === id);
  const tokenUrl =
    cfg.tokenUrl ?? (current && "tokenUrl" in current ? current.tokenUrl : undefined);
  if (!tokenUrl)
    throw new ConfigError(
      `${where}.tokenUrl: scheme "${id}" has no token URL in the spec; set one`,
    );
  const scopes = cfg.scopes ?? (current && "scopes" in current ? current.scopes : undefined) ?? [];
  const flow = {
    tokenUrl,
    authorizationUrl: "",
    scopes: Object.fromEntries(scopes.map((s) => [s, ""])),
  };
  const profile = mapOAuth2(id, { [GRANT_FLOW[cfg.grant]]: flow });
  if (!profile) throw new ConfigError(`${where}: could not set up scheme "${id}"`);
  if (cfg.clientAuth && "clientIdEnv" in profile)
    (profile as { clientAuth?: "body" | "basic" }).clientAuth = cfg.clientAuth;
  ir.auth = [...ir.auth.filter((p) => p.id !== id && p.kind !== "none"), profile];
}

function applyLogin(ir: IR, login: LoginConfig | false): void {
  // Config replaces whatever detection found.
  ir.auth = ir.auth.filter((p) => p.kind !== "login");
  if (login === false) return;
  const where = "auth.login";
  if (!login || typeof login !== "object")
    throw new ConfigError(`${where}: expected an object or false`);
  if (typeof login.operation !== "string" || !login.operation)
    throw new ConfigError(`${where}.operation: expected an operationId or "METHOD /path"`);
  const m = login.operation.match(/^([A-Za-z]+)\s+(\/\S*)$/);
  const op = m
    ? ir.operations.find((o) => o.method === m[1]!.toUpperCase() && o.path === m[2])
    : ir.operations.find((o) => o.id === login.operation);
  if (!op)
    throw new ConfigError(`${where}.operation: no operation "${login.operation}" in the spec`);
  if (!login.body || typeof login.body !== "object" || Array.isArray(login.body))
    throw new ConfigError(
      `${where}.body: expected an object of strings, e.g. {"password": "\${API_PASS}"}`,
    );
  for (const [k, v] of Object.entries(login.body))
    if (typeof v !== "string") throw new ConfigError(`${where}.body.${k}: expected a string`);
  const schemes = ir.auth.filter((p) => p.kind !== "none" && p.kind !== "login");
  if (login.scheme !== undefined && !schemes.some((p) => p.id === login.scheme))
    throw new ConfigError(
      `${where}.scheme: no security scheme "${login.scheme}". Known: ${schemes.map((p) => p.id).join(", ") || "none"}`,
    );
  const scheme =
    login.scheme ??
    (schemes.filter((p) => p.kind === "bearer").length === 1
      ? schemes.find((p) => p.kind === "bearer")!.id
      : schemes.length === 1
        ? schemes[0]!.id
        : undefined);
  const profile: Login = {
    id: "login",
    kind: "login",
    operationId: op.id,
    body: login.body,
    tokenPath: login.token,
    expiresInPath: login.expiresIn,
    apply: login.use !== undefined ? parseUse(login.use) : undefined,
    scheme,
    source: "config",
  };
  ir.auth.push(profile);
}

/** "Authorization: Bearer {token}" | "query access_token={token}" | "cookie sid={token}" */
export function parseUse(use: string): NonNullable<Login["apply"]> {
  const where = "auth.login.use";
  if (typeof use !== "string") throw new ConfigError(`${where}: expected a string`);
  const kv = use.match(/^(query|cookie)\s+([^=\s]+)=(.*)$/i);
  if (kv) {
    if (!kv[3]!.includes("{token}")) throw new ConfigError(`${where}: missing {token}`);
    return { in: kv[1]!.toLowerCase() as "query" | "cookie", name: kv[2]!, format: kv[3]! };
  }
  const header = use.match(/^([A-Za-z0-9-]+):\s*(.*)$/);
  if (header) {
    if (!header[2]!.includes("{token}")) throw new ConfigError(`${where}: missing {token}`);
    return { in: "header", name: header[1]!, format: header[2]! };
  }
  throw new ConfigError(
    `${where}: expected "Header-Name: Bearer {token}", "query name={token}" or "cookie name={token}"`,
  );
}
