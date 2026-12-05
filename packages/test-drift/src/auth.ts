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

  for (const p of ir.auth) {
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
