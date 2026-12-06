import type { AuthProfile, IR } from "@loadam/core";
import { type SignableRequest, signerFor } from "./sign.js";

export interface ResolvedAuth {
  headers: Record<string, string>;
  query: Record<string, string>;
  /** Env vars the spec's auth needs that are not set. */
  missing: string[];
  notes: string[];
  /** Signs each request (HMAC, SigV4) once its URL and body are final. */
  sign?: (req: SignableRequest) => void;
}

/** The env var names loadam uses for each scheme — shared with the k6 and contract generators. */
export function apiKeyEnv(p: Extract<AuthProfile, { kind: "apiKey" }>): string {
  return p.valueEnv ?? p.name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

/** OpenAPI resolves a relative tokenUrl against the server URL. */
export function resolveTokenUrl(tokenUrl: string, baseUrl: string): string {
  if (/^https?:\/\//i.test(tokenUrl)) return tokenUrl;
  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  return new URL(tokenUrl.startsWith("/") ? tokenUrl : tokenUrl, base).toString();
}

/**
 * Build request credentials from the spec's security schemes and env vars,
 * fetching an OAuth2 client-credentials token when the spec uses one.
 */
export async function resolveAuth(
  ir: IR,
  env: Record<string, string | undefined>,
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedAuth> {
  const out: ResolvedAuth = { headers: {}, query: {}, missing: [], notes: [] };
  const need = (name: string) => {
    const v = env[name];
    if (!v) out.missing.push(name);
    return v;
  };

  // Logins first: their token stands in for the scheme they back, unless that
  // scheme's own env var is set.
  const loginFor = new Map<string, string>(); // scheme id → header/cookie value already applied
  for (const p of ir.auth) {
    if (p.kind !== "login") continue;
    const backed = p.scheme ? ir.auth.find((s) => s.id === p.scheme) : undefined;
    const staticEnv =
      backed?.kind === "bearer"
        ? (backed.tokenEnv ?? "API_TOKEN")
        : backed?.kind === "apiKey"
          ? apiKeyEnv(backed)
          : undefined;
    if (staticEnv && env[staticEnv]) continue;
    const ok = await login(ir, p, backed, env, baseUrl, fetchImpl, out);
    if (ok && p.scheme) loginFor.set(p.scheme, p.id);
  }

  for (const p of ir.auth) {
    if (loginFor.has(p.id)) continue;
    switch (p.kind) {
      case "bearer": {
        const token = need(p.tokenEnv ?? "API_TOKEN");
        if (token) out.headers.Authorization = `Bearer ${token}`;
        break;
      }
      case "apiKey": {
        const value = need(apiKeyEnv(p));
        if (!value) break;
        if (p.in === "header") out.headers[p.name] = value;
        else if (p.in === "query") out.query[p.name] = value;
        else {
          const prev = out.headers.Cookie ? `${out.headers.Cookie}; ` : "";
          out.headers.Cookie = `${prev}${p.name}=${encodeURIComponent(value)}`;
        }
        break;
      }
      case "basic": {
        const u = need(p.userEnv ?? "API_USER");
        const pw = need(p.passEnv ?? "API_PASS");
        if (u && pw)
          out.headers.Authorization = `Basic ${Buffer.from(`${u}:${pw}`).toString("base64")}`;
        break;
      }
      case "oauth2_cc":
      case "oauth2_password":
      case "oauth2_refresh": {
        const token = await oauthToken(p, env, baseUrl, fetchImpl, out, need);
        if (token) out.headers.Authorization = `Bearer ${token}`;
        break;
      }
      case "hmac":
      case "sigv4": {
        const s = signerFor(p, env);
        out.missing.push(...s.missing);
        if (s.sign) {
          const prev = out.sign;
          const next = s.sign;
          out.sign = prev
            ? (req) => {
                prev(req);
                next(req);
              }
            : next;
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

type OAuth = Extract<AuthProfile, { kind: "oauth2_cc" | "oauth2_password" | "oauth2_refresh" }>;

/** One token request for any of the three OAuth2 grants loadam supports. */
async function oauthToken(
  p: OAuth,
  env: Record<string, string | undefined>,
  baseUrl: string,
  fetchImpl: typeof fetch,
  out: ResolvedAuth,
  need: (name: string) => string | undefined,
): Promise<string | undefined> {
  const form = new URLSearchParams();
  let clientId: string | undefined;
  let clientSecret: string | undefined;
  if (p.kind === "oauth2_cc") {
    clientId = need(p.clientIdEnv);
    clientSecret = need(p.clientSecretEnv);
    if (!clientId || !clientSecret) return undefined;
    form.set("grant_type", "client_credentials");
  } else if (p.kind === "oauth2_password") {
    const user = need(p.usernameEnv);
    const pass = need(p.passwordEnv);
    if (!user || !pass) return undefined;
    form.set("grant_type", "password");
    form.set("username", user);
    form.set("password", pass);
    clientId = p.clientIdEnv ? env[p.clientIdEnv] : undefined;
    clientSecret = p.clientSecretEnv ? env[p.clientSecretEnv] : undefined;
  } else {
    const refresh = need(p.refreshTokenEnv);
    clientId = need(p.clientIdEnv);
    if (!refresh || !clientId) return undefined;
    form.set("grant_type", "refresh_token");
    form.set("refresh_token", refresh);
    clientSecret = p.clientSecretEnv ? env[p.clientSecretEnv] : undefined;
  }
  if (p.scopes?.length) form.set("scope", p.scopes.join(" "));
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };
  if (clientId && p.clientAuth === "basic") {
    const pair = `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret ?? "")}`;
    headers.authorization = `Basic ${Buffer.from(pair).toString("base64")}`;
  } else if (clientId) {
    form.set("client_id", clientId);
    if (clientSecret) form.set("client_secret", clientSecret);
  }
  const url = resolveTokenUrl(p.tokenUrl, baseUrl);
  try {
    const resp = await fetchImpl(url, { method: "POST", headers, body: form });
    const json = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
    };
    if (resp.ok && json.access_token) return json.access_token;
    out.notes.push(
      `OAuth2 ${form.get("grant_type")} token request to ${url} failed (${resp.status}${json.error ? `, ${json.error}` : ""}).`,
    );
  } catch (err) {
    out.notes.push(
      `OAuth2 token request to ${url} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return undefined;
}

type Login = Extract<AuthProfile, { kind: "login" }>;

/** Call the spec's login operation and apply the token (or session cookie) to `out`. */
async function login(
  ir: IR,
  p: Login,
  backed: AuthProfile | undefined,
  env: Record<string, string | undefined>,
  baseUrl: string,
  fetchImpl: typeof fetch,
  out: ResolvedAuth,
): Promise<boolean> {
  const op = ir.operations.find((o) => o.id === p.operationId);
  if (!op) return false;
  const body: Record<string, string> = {};
  let ready = true;
  for (const [k, v] of Object.entries(p.body)) {
    body[k] = v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => {
      const value = env[name];
      if (!value) {
        if (!out.missing.includes(name)) out.missing.push(name);
        ready = false;
      }
      return value ?? "";
    });
  }
  if (!ready) return false;
  const form = Object.keys(op.body?.contentTypes ?? {})[0]?.startsWith(
    "application/x-www-form-urlencoded",
  );
  const url = baseUrl.replace(/\/$/, "") + op.path;
  try {
    const resp = await fetchImpl(url, {
      method: op.method,
      headers: {
        "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
        accept: "application/json",
      },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
    });
    if (!resp.ok) {
      out.notes.push(`Login via ${op.method} ${op.path} failed (${resp.status}).`);
      return false;
    }
    if (!p.tokenPath) {
      const cookies = resp.headers.getSetCookie?.() ?? [];
      const pairs = cookies.map((c) => c.split(";")[0]!).filter(Boolean);
      if (pairs.length === 0) {
        out.notes.push(`Login via ${op.method} ${op.path} set no cookie.`);
        return false;
      }
      const prev = out.headers.Cookie ? `${out.headers.Cookie}; ` : "";
      out.headers.Cookie = prev + pairs.join("; ");
      return true;
    }
    const json = (await resp.json().catch(() => undefined)) as unknown;
    let token: unknown = json;
    for (const k of p.tokenPath.split(".")) {
      token =
        token && typeof token === "object" ? (token as Record<string, unknown>)[k] : undefined;
    }
    if (typeof token !== "string" || !token) {
      out.notes.push(`Login response has no token at "${p.tokenPath}".`);
      return false;
    }
    const apply =
      p.apply ??
      (backed?.kind === "apiKey"
        ? { in: backed.in, name: backed.name, format: "{token}" }
        : { in: "header" as const, name: "Authorization", format: "Bearer {token}" });
    const value = apply.format.split("{token}").join(token);
    if (apply.in === "query") out.query[apply.name] = value;
    else if (apply.in === "cookie") {
      const prev = out.headers.Cookie ? `${out.headers.Cookie}; ` : "";
      out.headers.Cookie = `${prev}${apply.name}=${value}`;
    } else out.headers[apply.name] = value;
    return true;
  } catch (err) {
    out.notes.push(
      `Login via ${op.method} ${op.path} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}
