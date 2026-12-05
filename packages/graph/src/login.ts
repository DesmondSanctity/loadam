import type { AuthProfile, IR, Operation, SchemaRefOrInline } from "@loadam/core";

type Login = Extract<AuthProfile, { kind: "login" }>;
type Prop = {
  type?: string | string[];
  properties?: Record<string, Prop>;
  required?: string[];
  allOf?: Prop[];
  $ref?: string;
  default?: unknown;
  enum?: unknown[];
  example?: unknown;
};

/**
 * Finding the operation that logs in, so load tests can fetch their own
 * tokens instead of needing a pasted one that expires.
 *
 * A candidate is a POST that needs no credentials itself, whose path or id
 * says login (login, signin, sessions, auth, token), whose body takes a user
 * and a password, and whose 2xx response carries a token field (or sets a
 * cookie). loadam only acts on exactly one candidate it can wire up; anything
 * else is reported so the user can declare it in loadam.config.json.
 */
export interface LoginCandidate {
  operationId: string;
  method: string;
  path: string;
  body: Record<string, string>;
  tokenPath?: string;
  expiresInPath?: string;
  /** No token field, but the response sets a cookie. */
  cookie: boolean;
}

export interface LoginDetection {
  candidates: LoginCandidate[];
  /** The profile added to ir.auth, when detection was confident. */
  added?: Login;
  /** Why nothing was added despite candidates. */
  reason?: string;
}

const PATH_RE = /(^|[^a-z])(log-?in|sign-?in|sessions?|auth|authenticate|tokens?)([^a-z]|$)/i;
const ID_RE = /log-?in|sign-?in|authenticate|create_?session|(create|get|issue)_?token/i;
const NOT_LOGIN_RE =
  /refresh|log-?out|sign-?out|register|sign-?up|reset|forgot|verify|otp|mfa|revoke/i;
const PASSWORD_RE = /^(password|pass|passwd|pwd|secret)$/i;
const USER_RE = /^(email|e_?mail|username|user_?name|user|login|identifier|phone)$/i;
const TOKEN_FIELDS = [
  "access_token",
  "accessToken",
  "token",
  "jwt",
  "auth_token",
  "authToken",
  "session_token",
  "sessionToken",
  "id_token",
  "idToken",
];
const EXPIRES_FIELDS = ["expires_in", "expiresIn", "ttl"];
const ENVELOPES = ["data", "result", "session", "auth", "tokens", "payload"];

export const LOGIN_ENV = { user: "API_USER", pass: "API_PASS" } as const;

export function findLoginCandidates(ir: IR): LoginCandidate[] {
  const out: LoginCandidate[] = [];
  for (const op of ir.operations) {
    const c = candidate(ir, op);
    if (c) out.push(c);
  }
  return out;
}

/**
 * Add a `login` auth profile when the spec has exactly one login operation
 * and it is clear which scheme its token is for. Leaves ir.auth alone if a
 * login profile already exists. Mutates and returns the detection result.
 */
export function detectLogin(ir: IR): LoginDetection {
  const candidates = findLoginCandidates(ir);
  if (ir.auth.some((p) => p.kind === "login")) return { candidates };
  if (candidates.length === 0) return { candidates };
  if (candidates.length > 1)
    return {
      candidates,
      reason: `${candidates.length} operations look like logins (${candidates.map((c) => c.operationId).join(", ")})`,
    };
  const c = candidates[0]!;
  const target = schemeFor(ir, c);
  if (target === null)
    return {
      candidates,
      reason: "the spec has several security schemes, so it is unclear which one the token is for",
    };
  const added: Login = {
    id: "login",
    kind: "login",
    operationId: c.operationId,
    body: c.body,
    tokenPath: c.tokenPath,
    expiresInPath: c.expiresInPath,
    scheme: target,
    source: "detected",
  };
  ir.auth.push(added);
  return { candidates, added };
}

/** The scheme a login's token stands in for: undefined = every gated op, null = can't tell. */
function schemeFor(ir: IR, c: LoginCandidate): string | undefined | null {
  const profiles = ir.auth.filter((p) => p.kind !== "none");
  if (c.cookie) {
    const cookieKeys = profiles.filter((p) => p.kind === "apiKey" && p.in === "cookie");
    if (cookieKeys.length === 1) return cookieKeys[0]!.id;
    return profiles.length === 0 ? undefined : cookieKeys.length === 0 ? undefined : null;
  }
  const bearer = profiles.filter((p) => p.kind === "bearer");
  if (bearer.length === 1) return bearer[0]!.id;
  if (bearer.length > 1) return null;
  const keys = profiles.filter((p) => p.kind === "apiKey" && p.in !== "cookie");
  if (keys.length === 1) return keys[0]!.id;
  return profiles.length === 0 ? undefined : null;
}

function candidate(ir: IR, op: Operation): LoginCandidate | null {
  if (op.method !== "POST") return null;
  const req = op.securityRequirements;
  if (req && req.length > 0 && !req.some((s) => s.length === 0)) return null;
  const named = PATH_RE.test(op.path) || ID_RE.test(op.id);
  if (!named || NOT_LOGIN_RE.test(op.path) || NOT_LOGIN_RE.test(op.id)) return null;

  const media = Object.entries(op.body?.contentTypes ?? {}).find(
    ([ct]) => ct.includes("json") || ct.startsWith("application/x-www-form-urlencoded"),
  );
  if (!media) return null;
  const reqSchema = resolve(ir, media[1].schema);
  const props = properties(ir, reqSchema);
  const names = Object.keys(props);
  const pass = names.find((n) => PASSWORD_RE.test(n));
  const user = names.find((n) => USER_RE.test(n));
  if (!pass || !user) return null;

  const body: Record<string, string> = {
    [user]: `\${${LOGIN_ENV.user}}`,
    [pass]: `\${${LOGIN_ENV.pass}}`,
  };
  for (const name of required(ir, reqSchema)) {
    if (name in body) continue;
    const p = resolve(ir, props[name]);
    const v = p?.default ?? (p?.enum?.length === 1 ? p.enum[0] : undefined) ?? p?.example;
    if (v === undefined || typeof v === "object") return null; // can't fill it in
    body[name] = String(v);
  }

  for (const r of op.responses) {
    if (typeof r.status !== "number" || r.status < 200 || r.status >= 300) continue;
    const json = Object.entries(r.contentTypes ?? {}).find(([ct]) => ct.includes("json"));
    const found = json ? tokenIn(ir, resolve(ir, json[1].schema)) : undefined;
    if (found)
      return {
        operationId: op.id,
        method: op.method,
        path: op.path,
        body,
        tokenPath: found.tokenPath,
        expiresInPath: found.expiresInPath,
        cookie: false,
      };
    if (r.headers?.some((h) => h.name.toLowerCase() === "set-cookie"))
      return { operationId: op.id, method: op.method, path: op.path, body, cookie: true };
  }
  return null;
}

function tokenIn(
  ir: IR,
  schema: Prop | undefined,
): { tokenPath: string; expiresInPath?: string } | undefined {
  const at = (s: Prop | undefined, prefix: string) => {
    const props = properties(ir, s);
    const token = TOKEN_FIELDS.find((f) => f in props && isString(ir, props[f]));
    if (!token) return undefined;
    const exp = EXPIRES_FIELDS.find((f) => f in props);
    return {
      tokenPath: prefix + token,
      expiresInPath: exp ? prefix + exp : undefined,
    };
  };
  const top = at(schema, "");
  if (top) return top;
  const props = properties(ir, schema);
  for (const env of ENVELOPES) {
    if (!(env in props)) continue;
    const inner = at(resolve(ir, props[env]), `${env}.`);
    if (inner) return inner;
  }
  return undefined;
}

function isString(ir: IR, p: Prop | undefined): boolean {
  const r = resolve(ir, p);
  if (!r || r.type === undefined) return true;
  return Array.isArray(r.type) ? r.type.includes("string") : r.type === "string";
}

function resolve(ir: IR, s: Prop | SchemaRefOrInline | undefined, depth = 0): Prop | undefined {
  if (s === undefined || depth > 8) return undefined;
  if (typeof s === "string") return resolve(ir, ir.schemas[s]?.jsonSchema as Prop, depth + 1);
  const js = (
    "jsonSchema" in (s as object) ? (s as { jsonSchema: unknown }).jsonSchema : s
  ) as Prop;
  if (js?.$ref) return resolve(ir, ir.schemas[js.$ref]?.jsonSchema as Prop, depth + 1);
  return js;
}

function properties(ir: IR, s: Prop | undefined): Record<string, Prop> {
  if (!s) return {};
  const own = { ...(s.properties ?? {}) };
  for (const part of s.allOf ?? []) Object.assign(own, properties(ir, resolve(ir, part)));
  return own;
}

function required(ir: IR, s: Prop | undefined): string[] {
  if (!s) return [];
  return [...(s.required ?? []), ...(s.allOf ?? []).flatMap((p) => required(ir, resolve(ir, p)))];
}
