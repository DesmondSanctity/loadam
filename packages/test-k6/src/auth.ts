import type { AuthProfile, IR, Operation } from "@loadam/core";

type Login = Extract<AuthProfile, { kind: "login" }>;

export interface AuthEmission {
  /** Required env vars (for .env.example and the CLI's prompts). */
  envVars: string[];
  /** Notes for the README and the CLI. */
  notes: string[];
  /** Operation ids that log in for an auth profile: kept out of the measured flow. */
  loginOps: string[];
  /** True when some credential can be fetched again (OAuth2, login). */
  renewable: boolean;
  /** The auth runtime for config.js: helpers, one entry per profile, `authFor`. */
  runtime: string;
  /** Requirement sets an operation's requests use: any one set, every profile in it. `[]` = public. */
  setsFor(op: Operation): string[][];
}

const ENV_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** The env var loadam reads an apiKey from — shared with drift and contract. */
export function apiKeyEnv(p: Extract<AuthProfile, { kind: "apiKey" }>): string {
  return p.valueEnv ?? p.name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

/**
 * Translate IR auth profiles into the k6 runtime that applies them.
 *
 * Each operation sends the credentials its own `security` asks for: public
 * operations send none, and two schemes never overwrite each other. Tokens
 * from OAuth2 or a login call are cached per VU, fetched again shortly before
 * they expire, and once more if the API answers 401.
 *
 * Secrets are *never* inlined. Every credential comes from an env var, or
 * from that VU's row of users.csv when the rig has one.
 */
export function emitAuth(ir: IR): AuthEmission {
  const envVars = new Set<string>();
  const notes: string[] = [];
  const profiles = ir.auth.filter((p) => p.kind !== "none");
  const known = new Set(profiles.map((p) => p.id));
  const logins = profiles.filter((p): p is Login => p.kind === "login");
  const backing = new Map<string, Login>(); // scheme id → login that supplies it
  for (const l of logins) if (l.scheme && known.has(l.scheme)) backing.set(l.scheme, l);
  const globalLogins = logins.filter((l) => !l.scheme || !known.has(l.scheme)).map((l) => l.id);
  const opsById = new Map(ir.operations.map((o) => [o.id, o]));

  const entries: string[] = [];
  const fetchers: string[] = [];
  const renew: Record<string, string> = {};

  for (const l of logins) {
    const op = opsById.get(l.operationId);
    if (!op) {
      notes.push(`Login "${l.id}": operation "${l.operationId}" is not in the spec; skipped.`);
      continue;
    }
    for (const v of placeholders(l.body)) envVars.add(v);
    fetchers.push(emitLoginFetcher(l, op));
    renew[l.id] = l.id;
    const where = l.tokenPath
      ? `reads the token from \`${l.tokenPath}\``
      : "keeps the session cookie";
    notes.push(
      `Login ("${l.id}"): each VU calls ${op.method} ${op.path} with ${[...placeholders(l.body)].map((v) => `\`${v}\``).join(", ") || "the configured body"}, ${where}, and logs in again when it expires or the API answers 401.`,
    );
  }

  for (const p of profiles) {
    if (p.kind === "login") {
      if (!opsById.has(p.operationId)) continue;
      const fn = loginFn(p);
      entries.push(
        entry(
          p.id,
          readyFor(placeholders(p.body)),
          `if (!(${readyFor(placeholders(p.body))})) return; const t = __cached(${lit(p.id)}, ${fn}); if (t) ${applyToken(p, "t", p.apply)}`,
        ),
      );
      continue;
    }
    const login = backing.get(p.id);
    const viaLogin = login && opsById.has(login.operationId) ? login : undefined;
    switch (p.kind) {
      case "bearer": {
        const env = p.tokenEnv ?? "API_TOKEN";
        if (viaLogin) {
          renew[p.id] = viaLogin.id;
          notes.push(`\`${env}\` is optional: set it to use a fixed token instead of logging in.`);
          entries.push(
            entry(
              p.id,
              `!!__env(${lit(env)}) || (${readyFor(placeholders(viaLogin.body))})`,
              `const s = __env(${lit(env)}); if (s) { h['Authorization'] = 'Bearer ' + s; return; } if (!(${readyFor(placeholders(viaLogin.body))})) return; const t = __cached(${lit(viaLogin.id)}, ${loginFn(viaLogin)}); if (t) ${applyToken(viaLogin, "t", viaLogin.apply ?? { in: "header", name: "Authorization", format: "Bearer {token}" })}`,
            ),
          );
        } else {
          envVars.add(env);
          entries.push(
            entry(
              p.id,
              `!!__env(${lit(env)})`,
              `const t = __env(${lit(env)}); if (t) h['Authorization'] = 'Bearer ' + t;`,
            ),
          );
        }
        break;
      }
      case "apiKey": {
        const env = apiKeyEnv(p);
        const put = (v: string) =>
          p.in === "header"
            ? `h[${lit(p.name)}] = ${v};`
            : p.in === "query"
              ? `q[${lit(p.name)}] = ${v};`
              : `__cookie(h, ${lit(p.name)}, ${v});`;
        if (viaLogin) {
          renew[p.id] = viaLogin.id;
          entries.push(
            entry(
              p.id,
              `!!__env(${lit(env)}) || (${readyFor(placeholders(viaLogin.body))})`,
              `const s = __env(${lit(env)}); if (s) { ${put("s")} return; } if (!(${readyFor(placeholders(viaLogin.body))})) return; const t = __cached(${lit(viaLogin.id)}, ${loginFn(viaLogin)}); if (t) ${applyToken(viaLogin, "t", viaLogin.apply ?? { in: p.in, name: p.name, format: "{token}" })}`,
            ),
          );
        } else {
          envVars.add(env);
          entries.push(
            entry(p.id, `!!__env(${lit(env)})`, `const v = __env(${lit(env)}); if (v) ${put("v")}`),
          );
        }
        break;
      }
      case "basic": {
        const u = p.userEnv ?? "API_USER";
        const pw = p.passEnv ?? "API_PASS";
        envVars.add(u);
        envVars.add(pw);
        entries.push(
          entry(
            p.id,
            `!!(__env(${lit(u)}) && __env(${lit(pw)}))`,
            `const u = __env(${lit(u)}); const pw = __env(${lit(pw)}); if (u && pw) h['Authorization'] = 'Basic ' + encoding.b64encode(u + ':' + pw);`,
          ),
        );
        break;
      }
      case "oauth2_cc": {
        envVars.add(p.clientIdEnv);
        envVars.add(p.clientSecretEnv);
        renew[p.id] = p.id;
        fetchers.push(emitOAuthFetcher(p));
        notes.push(
          `OAuth2 client credentials ("${p.id}"): each VU fetches a token from ${p.tokenUrl} using \`${p.clientIdEnv}\`/\`${p.clientSecretEnv}\`, and fetches a new one before it expires.`,
        );
        entries.push(
          entry(
            p.id,
            `!!(__env(${lit(p.clientIdEnv)}) && __env(${lit(p.clientSecretEnv)}))`,
            `const t = __cached(${lit(p.id)}, ${oauthFn(p)}); if (t) h['Authorization'] = 'Bearer ' + t;`,
          ),
        );
        break;
      }
      case "custom":
        notes.push(`Custom auth signer "${p.signerRef}": wire it up by hand in config.js.`);
        entries.push(entry(p.id, "false", ""));
        break;
    }
  }

  const loginOps = logins.map((l) => l.operationId).filter((id) => opsById.has(id));
  const loginOpSet = new Set(loginOps);
  const flat = profiles.filter((p) => p.kind !== "login").map((p) => p.id);

  const setsFor = (op: Operation): string[][] => {
    if (loginOpSet.has(op.id)) return [];
    const req = op.securityRequirements;
    if (req === undefined) {
      // Nothing declared: send every scheme the spec defines, as loadam always has.
      const all = [...flat, ...globalLogins];
      return all.length > 0 ? [all] : [];
    }
    if (req.length === 0) return [];
    const sets = req.map((set) => set.map((r) => r.profileId).filter((id) => known.has(id)));
    // Prefer authenticating over the anonymous option (`{}`) when both are allowed.
    const authed = sets.filter((s) => s.length > 0).map((s) => [...s, ...globalLogins]);
    const anon = sets.filter((s) => s.length === 0);
    return [...authed, ...anon];
  };

  // Operations without their own `security` get these (also authHeaders() for hand-edited rigs).
  const defaultSets = (() => {
    const all = [...flat, ...globalLogins];
    return all.length > 0 ? [all] : [];
  })();

  const runtime = `
// ─── auth ──────────────────────────────────────────────────────────────────
// Credentials come from env vars, or from this VU's row of users.csv when the
// rig has one (a header row of env var names, then one user per row).

const USERS = (function () {
  try {
    return new SharedArray('loadam-users', function () { return __csv(open('./users.csv')); });
  } catch (_) {
    return [];
  }
})();

function __csv(text) {
  const lines = String(text).split(/\\r?\\n/).filter(function (l) { return l.trim() !== ''; });
  if (lines.length < 2) return [];
  const cells = function (l) { return l.split(',').map(function (c) { return c.trim().replace(/^"(.*)"$/, '$1'); }); };
  const head = cells(lines[0]);
  return lines.slice(1).map(function (l) {
    const row = {};
    const c = cells(l);
    for (let i = 0; i < head.length; i++) row[head[i]] = c[i] || '';
    return row;
  });
}

export function userCount() {
  return USERS.length;
}

function __env(name) {
  if (USERS.length > 0) {
    const row = USERS[(Math.max(__VU, 1) - 1) % USERS.length];
    if (row[name]) return row[name];
  }
  return (typeof __ENV !== 'undefined' && __ENV[name]) || '';
}

function __get(obj, path) {
  let cur = obj;
  for (const k of String(path).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur;
}

function __cookie(h, name, value) {
  h['Cookie'] = (h['Cookie'] ? h['Cookie'] + '; ' : '') + name + '=' + value;
}

// Seconds until the first of a response's cookies expires (Max-Age or Expires). 0 = unknown.
function __cookieTtl(res) {
  let ttl = 0;
  for (const n in res.cookies) {
    for (const c of res.cookies[n]) {
      let s = c.max_age > 0 ? c.max_age : 0;
      if (!s && c.expires) {
        const at = typeof c.expires === 'number' ? c.expires : Date.parse(c.expires);
        if (at > 0) s = Math.round((at - Date.now()) / 1000);
      }
      if (s > 0 && (!ttl || s < ttl)) ttl = s;
    }
  }
  return ttl;
}

// Expiry from a JWT's exp claim, in ms. 0 when the token is not a JWT.
function __jwtExp(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return 0;
  try {
    const claims = JSON.parse(encoding.b64decode(parts[1], 'rawurl', 's'));
    return typeof claims.exp === 'number' ? claims.exp * 1000 : 0;
  } catch (_) {
    return 0;
  }
}

// Absolute URL for an auth endpoint: relative ones resolve against BASE_URL.
function __authUrl(u) {
  if (/^https?:/i.test(u)) return u;
  if (u.charAt(0) === '/') return BASE_URL.replace(/^(https?:\\/\\/[^/]+).*$/i, '$1') + u;
  return BASE_URL.replace(/\\/$/, '') + '/' + u;
}

const authRefreshes = new Counter('loadam_auth_refreshes');
const __tokens = {};

// A fetched credential, cached per VU and fetched again shortly before it expires.
function __cached(id, fetchFn) {
  const now = Date.now();
  const c = __tokens[id];
  if (c && (!c.exp || now < c.exp - c.margin)) return c.token;
  const got = fetchFn();
  if (!got || !got.token) {
    // Don't fetch again on every request after a failure: wait a few seconds.
    __tokens[id] = { token: null, exp: now + 5000, margin: 0 };
    return null;
  }
  const exp = got.expiresIn > 0 ? now + got.expiresIn * 1000 : __jwtExp(got.token);
  if (c && c.token) authRefreshes.add(1);
  __tokens[id] = { token: got.token, exp: exp, margin: exp ? Math.min((exp - now) * 0.1, 30000) : 0 };
  return got.token;
}
${fetchers.join("")}
const AUTH = {
${entries.join(",\n")}
};

// Profile id → the cached credential it uses, for profiles that can fetch a new one.
const RENEW = ${JSON.stringify(renew)};

const DEFAULT_SETS = ${JSON.stringify(defaultSets)};

/**
 * Credentials for one request. \`sets\` is the operation's security: any one
 * set satisfies it, and every profile in that set is sent. The first set
 * whose credentials are all configured wins.
 */
export function authFor(sets) {
  const out = { headers: {}, query: {}, ids: [] };
  if (!sets || sets.length === 0) return out;
  let pick = sets[0];
  for (const s of sets) {
    if (s.every(function (id) { return AUTH[id] && AUTH[id].ready(); })) { pick = s; break; }
  }
  for (const id of pick) if (AUTH[id]) AUTH[id].apply(out.headers, out.query);
  out.ids = pick;
  return out;
}

/** Forget cached tokens behind these profiles. True when there is something to fetch again. */
export function renewAuth(ids) {
  let any = false;
  for (const id of ids || []) {
    const key = RENEW[id];
    if (!key) continue;
    if (__tokens[key]) __tokens[key].exp = 1;
    any = true;
  }
  return any;
}

/** Logins that fail with the current credentials, as readable messages. */
export function checkLogins() {
  const failed = [];
${logins
  .filter((l) => opsById.has(l.operationId))
  .map(
    (l) =>
      `  if (${readyFor(placeholders(l.body))} && !__cached(${lit(l.id)}, ${loginFn(l)})) failed.push(${lit(`login via ${opsById.get(l.operationId)!.method} ${opsById.get(l.operationId)!.path} failed`)});`,
  )
  .join("\n")}
  return failed;
}

export function authHeaders() {
  return authFor(DEFAULT_SETS).headers;
}

export function authQuery() {
  return authFor(DEFAULT_SETS).query;
}
`;

  return {
    envVars: [...envVars].sort(),
    notes,
    loginOps,
    renewable: Object.keys(renew).length > 0,
    runtime,
    setsFor,
  };
}

function entry(id: string, ready: string, apply: string): string {
  return `  ${lit(id)}: {
    ready: function () { return ${ready}; },
    apply: function (h, q) { ${apply} },
  }`;
}

function lit(s: string): string {
  return JSON.stringify(s);
}

function placeholders(body: Record<string, string>): Set<string> {
  const out = new Set<string>();
  for (const v of Object.values(body)) for (const m of v.matchAll(ENV_RE)) out.add(m[1]!);
  return out;
}

function readyFor(vars: Set<string>): string {
  return vars.size === 0 ? "true" : [...vars].map((v) => `!!__env(${lit(v)})`).join(" && ");
}

/** A `${VAR}` template as a JS expression. */
function template(value: string): string {
  const parts: string[] = [];
  let last = 0;
  for (const m of value.matchAll(ENV_RE)) {
    if (m.index! > last) parts.push(lit(value.slice(last, m.index)));
    parts.push(`__env(${lit(m[1]!)})`);
    last = m.index! + m[0].length;
  }
  if (last < value.length) parts.push(lit(value.slice(last)));
  return parts.length === 0 ? "''" : parts.join(" + ");
}

function fnName(prefix: string, id: string): string {
  return `${prefix}${id.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

function loginFn(l: Login): string {
  return fnName("__login_", l.id);
}

function oauthFn(p: AuthProfile): string {
  return fnName("__oauth_", p.id);
}

/** Put a fetched token where the login says. A cookie session's "token" is its cookies. */
function applyToken(l: Login, v: string, apply: Login["apply"]): string {
  if (!l.tokenPath) return `h['Cookie'] = (h['Cookie'] ? h['Cookie'] + '; ' : '') + ${v};`;
  const a = apply ?? { in: "header" as const, name: "Authorization", format: "Bearer {token}" };
  const value = a.format
    .split("{token}")
    .map((s) => lit(s))
    .join(` + ${v} + `)
    .replace(/^"" \+ /, "")
    .replace(/ \+ ""$/, "");
  if (a.in === "query") return `q[${lit(a.name)}] = ${value};`;
  if (a.in === "cookie") return `__cookie(h, ${lit(a.name)}, ${value});`;
  return `h[${lit(a.name)}] = ${value};`;
}

function emitLoginFetcher(l: Login, op: Operation): string {
  const ct = Object.keys(op.body?.contentTypes ?? {})[0] ?? "application/json";
  const form = ct.startsWith("application/x-www-form-urlencoded");
  const fields = Object.entries(l.body)
    .map(([k, v]) => `${lit(k)}: ${template(v)}`)
    .join(", ");
  const method = op.method.toLowerCase() === "delete" ? "del" : op.method.toLowerCase();
  const payload = form ? "body" : "JSON.stringify(body)";
  // Cookie sessions: k6 empties each VU's cookie jar every iteration, so keep the cookies ourselves.
  const token = l.tokenPath
    ? `__get(b, ${lit(l.tokenPath)})`
    : "Object.keys(res.cookies).filter(function (n) { return res.cookies[n].length > 0; }).map(function (n) { return n + '=' + res.cookies[n][0].value; }).join('; ')";
  return `
// Log in by calling ${op.method} ${op.path} (${op.id}).
function ${loginFn(l)}() {
  const body = { ${fields} };
  const res = http.${method}(
    buildUrl(${lit(op.path)}, undefined, undefined, {}),
    ${payload},
    { headers: { 'Content-Type': ${lit(form ? "application/x-www-form-urlencoded" : "application/json")}, Accept: 'application/json' }, tags: { name: '__auth' } },
  );
  if (res.status < 200 || res.status >= 300) {
    console.warn('loadam: login via ${op.method} ${op.path} failed with ' + res.status);
    return null;
  }
  let b;
  try { b = res.json(); } catch (_) { b = undefined; }
  const token = ${token};
  if (!token) {
    console.warn('loadam: login response has ${l.tokenPath ? `no token at "${l.tokenPath}"` : "no cookies"}');
    return null;
  }
  return { token: String(token), expiresIn: ${l.tokenPath ? `Number(__get(b, ${lit(l.expiresInPath ?? "expires_in")})) || 0` : "__cookieTtl(res)"} };
}
`;
}

function emitOAuthFetcher(p: Extract<AuthProfile, { kind: "oauth2_cc" }>): string {
  const scope = p.scopes?.length
    ? ` + '&scope=' + encodeURIComponent(${lit(p.scopes.join(" "))})`
    : "";
  return `
// OAuth2 client credentials token for "${p.id}". A relative tokenUrl resolves against BASE_URL.
function ${oauthFn(p)}() {
  const id = __env(${lit(p.clientIdEnv)});
  const secret = __env(${lit(p.clientSecretEnv)});
  if (!id || !secret) return null;
  const url = __authUrl(${lit(p.tokenUrl)});
  const res = http.post(
    url,
    'grant_type=client_credentials&client_id=' + encodeURIComponent(id) + '&client_secret=' + encodeURIComponent(secret)${scope},
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, tags: { name: '__auth' } },
  );
  let body = {};
  try { body = res.json(); } catch (_) { body = {}; }
  if (res.status >= 200 && res.status < 300 && body && body.access_token) {
    return { token: body.access_token, expiresIn: Number(body.expires_in) || 0 };
  }
  console.warn('loadam: OAuth2 token request to ' + url + ' failed with ' + res.status);
  return null;
}
`;
}
