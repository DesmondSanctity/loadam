import type { AuthProfile, IR } from "@loadam/core";

export interface ResolvedAuth {
  headers: Record<string, string>;
  query: Record<string, string>;
  /** Env vars the spec's auth needs that are not set. */
  missing: string[];
  notes: string[];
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
      case "oauth2_cc": {
        const id = need(p.clientIdEnv);
        const secret = need(p.clientSecretEnv);
        if (!id || !secret) break;
        const url = resolveTokenUrl(p.tokenUrl, baseUrl);
        const body = new URLSearchParams({
          grant_type: "client_credentials",
          client_id: id,
          client_secret: secret,
        });
        if (p.scopes?.length) body.set("scope", p.scopes.join(" "));
        try {
          const resp = await fetchImpl(url, {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              accept: "application/json",
            },
            body,
          });
          const json = (await resp.json().catch(() => ({}))) as { access_token?: string };
          if (resp.ok && json.access_token)
            out.headers.Authorization = `Bearer ${json.access_token}`;
          else out.notes.push(`OAuth2 token request to ${url} failed (${resp.status}).`);
        } catch (err) {
          out.notes.push(
            `OAuth2 token request to ${url} failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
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
