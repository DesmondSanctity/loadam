import type { AuthProfile, IR, Operation } from "@loadam/core";

type Login = Extract<AuthProfile, { kind: "login" }>;

export interface AuthEmission {
  /** Required env vars (for .env.example and the CLI's prompts). */
  envVars: string[];
  /** Env vars used when set, never prompted for (listed in .env.example). */
  optionalEnvVars: string[];
  /** Notes for the README and the CLI. */
  notes: string[];
  /** Operation ids that log in for an auth profile: kept out of the measured flow. */
  loginOps: string[];
  /** True when some credential can be fetched again (OAuth2, login). */
  renewable: boolean;
  /** True when requests are signed (HMAC, SigV4): the rig calls signRequest() on each. */
  signing: boolean;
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
  const optionalEnv = new Set<string>();
  const notes: string[] = [];
  const profiles = ir.auth.filter((p) => p.kind !== "none");
  const known = new Set(profiles.map((p) => p.id));
  const logins = profiles.filter((p): p is Login => p.kind === "login");
  const backing = new Map<string, Login>(); // scheme id → login that supplies it
  for (const l of logins) if (l.scheme && known.has(l.scheme)) backing.set(l.scheme, l);
  const globalLogins = logins.filter((l) => !l.scheme || !known.has(l.scheme)).map((l) => l.id);
  const signers = profiles.filter((p): p is Signer => p.kind === "hmac" || p.kind === "sigv4");
  // Signers set up without a scheme go on every authenticated request, like global logins.
  const globalSigners = signers.filter((p) => !p.scheme).map((p) => p.id);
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
      case "oauth2_cc":
      case "oauth2_password":
      case "oauth2_refresh": {
        const { required, optional } = oauthEnv(p);
        for (const v of required) envVars.add(v);
        for (const v of optional) optionalEnv.add(v);
        renew[p.id] = p.id;
        fetchers.push(emitOAuthFetcher(p));
        notes.push(oauthNote(p));
        entries.push(
          entry(
            p.id,
            readyFor(new Set(required)),
            `const t = __cached(${lit(p.id)}, ${oauthFn(p)}); if (t) h['Authorization'] = 'Bearer ' + t;`,
          ),
        );
        break;
      }
      case "mtls":
        // The certificate belongs to the connection (options.tlsAuth), so requests carry nothing.
        entries.push(entry(p.id, "TLS_AUTH.length > 0", ""));
        break;
      case "custom":
        notes.push(`Custom auth signer "${p.signerRef}": wire it up by hand in config.js.`);
        entries.push(entry(p.id, "false", ""));
        break;
      case "hmac": {
        const need = [p.secretEnv, ...(p.keyIdEnv ? [p.keyIdEnv] : [])];
        for (const v of need) envVars.add(v);
        const cfg = {
          algorithm: p.algorithm,
          secretEncoding: p.secretEncoding,
          signatureEncoding: p.signatureEncoding,
          stringToSign: p.stringToSign,
          headers: p.headers,
        };
        entries.push(
          entry(
            p.id,
            readyFor(new Set(need)),
            "",
            `__hmacSign(req, ${JSON.stringify(cfg)}, __env(${lit(p.secretEnv)}), ${p.keyIdEnv ? `__env(${lit(p.keyIdEnv)})` : "''"});`,
          ),
        );
        notes.push(
          `Signed requests ("${p.id}"): each request gets an HMAC-${p.algorithm.toUpperCase()} signature keyed with \`${p.secretEnv}\`, in ${Object.keys(
            p.headers,
          )
            .map((h) => `\`${h}\``)
            .join(
              ", ",
            )}. Signatures carry a timestamp, so keep the load generator's clock in sync.`,
        );
        break;
      }
      case "sigv4": {
        envVars.add(p.accessKeyIdEnv);
        envVars.add(p.secretAccessKeyEnv);
        optionalEnv.add(p.sessionTokenEnv);
        entries.push(
          entry(
            p.id,
            readyFor(new Set([p.accessKeyIdEnv, p.secretAccessKeyEnv])),
            "",
            `__sigv4Sign(req, ${lit(p.region)}, ${lit(p.service)}, __env(${lit(p.accessKeyIdEnv)}), __env(${lit(p.secretAccessKeyEnv)}), __env(${lit(p.sessionTokenEnv)}));`,
          ),
        );
        notes.push(
          `AWS SigV4 ("${p.id}"): requests are signed for ${p.service} in ${p.region} with \`${p.accessKeyIdEnv}\` and \`${p.secretAccessKeyEnv}\` (and \`${p.sessionTokenEnv}\` when set). Keep the load generator's clock in sync: AWS rejects signatures more than 5 minutes off.`,
        );
        break;
      }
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
    const authed = sets
      .filter((s) => s.length > 0)
      .map((s) => [...s, ...globalLogins, ...globalSigners.filter((id) => !s.includes(id))]);
    const anon = sets.filter((s) => s.length === 0);
    return [...authed, ...anon];
  };

  // Operations without their own `security` get these (also authHeaders() for hand-edited rigs).
  const defaultSets = (() => {
    const all = [...flat, ...globalLogins];
    return all.length > 0 ? [all] : [];
  })();

  const oauth = profiles.filter((p): p is OAuth => OAUTH_KINDS.has(p.kind));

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
    const row = USERS[__row(__VU)];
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

// Client certificate for mutual TLS: absolute paths from \`loadam test --cert/--key\`,
// read once at init. k6 sends it on every connection.
export const TLS_AUTH = (function () {
  const cert = typeof __ENV !== 'undefined' && __ENV.LOADAM_TLS_CERT;
  const key = typeof __ENV !== 'undefined' && __ENV.LOADAM_TLS_KEY;
  if (!cert || !key) return [];
  // No \`domains\`: k6 deprecated it and picks the certificate per server itself.
  const auth = { cert: open(cert), key: open(key) };
  if (__ENV.LOADAM_TLS_KEY_PASS) auth.password = __ENV.LOADAM_TLS_KEY_PASS;
  return [auth];
})();

const authRefreshes = new Counter('loadam_auth_refreshes');

// Refresh tokens a provider handed back (rotation), per VU.
const __refresh = {};

// This VU's row of users.csv, or -1 without one.
function __row(vu) {
  return USERS.length > 0 ? (Math.max(vu, 1) - 1) % USERS.length : -1;
}

/** What setup() learned that VUs need: refresh tokens it rotated while checking credentials. */
export function authHandoff() {
  return { row: __row(__VU), refresh: Object.assign({}, __refresh) };
}

let __adopted = false;

/** Take over refresh tokens setup() rotated, so the VU that shares its user doesn't send a spent one. */
export function adoptAuth(data) {
  if (__adopted) return;
  __adopted = true;
  if (data && data.refresh && data.row === __row(__VU)) Object.assign(__refresh, data.refresh);
}
${oauth.length > 0 ? OAUTH_RUNTIME : ""}${signers.length > 0 ? SIGN_RUNTIME : ""}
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

${
  signers.length > 0
    ? `/** Sign a request once its URL, body and headers are final. req is { method, url, body, headers }. */
export function signRequest(a, req) {
  for (const id of a.ids || []) if (AUTH[id] && AUTH[id].sign && AUTH[id].ready()) AUTH[id].sign(req);
  return req;
}

`
    : ""
}/** Forget cached tokens behind these profiles. True when there is something to fetch again. */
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

/** Logins and token requests that fail with the current credentials, as readable messages. */
export function checkLogins() {
  const failed = [];
${oauth
  .map(
    (p) =>
      `  if (${readyFor(new Set(oauthEnv(p).required))} && !__cached(${lit(p.id)}, ${oauthFn(p)})) failed.push(${lit(`OAuth2 ${GRANT[p.kind]} token request to ${p.tokenUrl} failed`)});`,
  )
  .join("\n")}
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
    optionalEnvVars: [...optionalEnv].filter((v) => !envVars.has(v)).sort(),
    notes,
    loginOps,
    renewable: Object.keys(renew).length > 0,
    signing: signers.length > 0,
    runtime,
    setsFor,
  };
}

function entry(id: string, ready: string, apply: string, sign?: string): string {
  return `  ${lit(id)}: {
    ready: function () { return ${ready}; },
    apply: function (h, q) { ${apply} },${sign ? `\n    sign: function (req) { ${sign} },` : ""}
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

type OAuth = Extract<AuthProfile, { kind: "oauth2_cc" | "oauth2_password" | "oauth2_refresh" }>;

const OAUTH_KINDS = new Set<string>(["oauth2_cc", "oauth2_password", "oauth2_refresh"]);

const GRANT: Record<OAuth["kind"], string> = {
  oauth2_cc: "client_credentials",
  oauth2_password: "password",
  oauth2_refresh: "refresh_token",
};

/** Env vars an OAuth2 profile can't work without, and ones it sends only when set. */
export function oauthEnv(p: OAuth): { required: string[]; optional: string[] } {
  switch (p.kind) {
    case "oauth2_cc":
      return { required: [p.clientIdEnv, p.clientSecretEnv], optional: [] };
    case "oauth2_password":
      return {
        required: [p.usernameEnv, p.passwordEnv],
        optional: [p.clientIdEnv, p.clientSecretEnv].filter((v): v is string => !!v),
      };
    case "oauth2_refresh":
      return {
        required: [p.refreshTokenEnv, p.clientIdEnv],
        optional: p.clientSecretEnv ? [p.clientSecretEnv] : [],
      };
  }
}

function oauthNote(p: OAuth): string {
  const env = (vs: string[]) => vs.map((v) => `\`${v}\``).join(", ");
  const { required, optional } = oauthEnv(p);
  const extra = optional.length ? ` (${env(optional)} too, if your server wants them)` : "";
  switch (p.kind) {
    case "oauth2_cc":
      return `OAuth2 client credentials ("${p.id}"): each VU fetches a token from ${p.tokenUrl} using ${env(required)}, and fetches a new one before it expires.`;
    case "oauth2_password":
      return `OAuth2 password grant ("${p.id}"): each VU swaps ${env(required)}${extra} for a token at ${p.tokenUrl}, and does it again before the token expires. Give each VU its own user with users.csv.`;
    case "oauth2_refresh":
      return `OAuth2 refresh token ("${p.id}"): sign in once by hand (browser, PKCE or device flow) and put the refresh token in \`${p.refreshTokenEnv}\`. Each VU swaps it for access tokens at ${p.tokenUrl} using ${env(required.slice(1))}${extra}. If your provider rotates refresh tokens, give each VU its own with users.csv.`;
  }
}

function emitOAuthFetcher(p: OAuth): string {
  const fields: string[] = [`grant_type: ${lit(GRANT[p.kind])}`];
  if (p.kind === "oauth2_password")
    fields.push(`username: __env(${lit(p.usernameEnv)})`, `password: __env(${lit(p.passwordEnv)})`);
  if (p.kind === "oauth2_refresh")
    // A rotated refresh token replaces the configured one for this VU.
    fields.push(`refresh_token: __refresh[${lit(p.id)}] || __env(${lit(p.refreshTokenEnv)})`);
  if (p.scopes?.length) fields.push(`scope: ${lit(p.scopes.join(" "))}`);
  const client = (v: string | undefined) => (v ? `__env(${lit(v)})` : "''");
  return `
// OAuth2 ${GRANT[p.kind]} token for "${p.id}". A relative tokenUrl resolves against BASE_URL.
function ${oauthFn(p)}() {
  return __oauthToken(${lit(p.id)}, ${lit(p.tokenUrl)}, { ${fields.join(", ")} }, ${client(p.clientIdEnv)}, ${client(p.clientSecretEnv)}, ${p.clientAuth === "basic"});
}
`;
}

/** The shared token request behind every OAuth2 grant. */
const OAUTH_RUNTIME = `
function __oauthToken(id, tokenUrl, form, clientId, clientSecret, basic) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (clientId && basic) {
    headers['Authorization'] = 'Basic ' + encoding.b64encode(encodeURIComponent(clientId) + ':' + encodeURIComponent(clientSecret || ''));
  } else if (clientId) {
    form.client_id = clientId;
    if (clientSecret) form.client_secret = clientSecret;
  }
  const body = Object.keys(form)
    .filter(function (k) { return form[k] !== undefined && form[k] !== ''; })
    .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(form[k]); })
    .join('&');
  const url = __authUrl(tokenUrl);
  const res = http.post(url, body, { headers: headers, tags: { name: '__auth' } });
  let b = {};
  try { b = res.json() || {}; } catch (_) { b = {}; }
  if (res.status >= 200 && res.status < 300 && b.access_token) {
    if (form.grant_type === 'refresh_token' && b.refresh_token) __refresh[id] = String(b.refresh_token);
    return { token: String(b.access_token), expiresIn: Number(b.expires_in) || 0 };
  }
  if (form.grant_type === 'refresh_token' && b.error === 'invalid_grant') {
    console.warn('loadam: refresh token was rejected by ' + url + '. If your provider rotates refresh tokens, give each VU its own with users.csv.');
  } else {
    console.warn('loadam: OAuth2 token request to ' + url + ' failed with ' + res.status + (b.error ? ' (' + b.error + ')' : ''));
  }
  return null;
}
`;

type Signer = Extract<AuthProfile, { kind: "hmac" | "sigv4" }>;

/**
 * Request signing for config.js: HMAC with the API's own recipe, and AWS
 * SigV4. Self-contained (k6/crypto only, no remote imports), and kept in step
 * with the Node signers in @loadam/test-drift by a shared test.
 */
export const SIGN_RUNTIME = `
// Request signing. A signature covers the final method, URL and body, so it's
// computed per request by signRequest(), after the request is built.

function __hex(buf) {
  const b = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
  return out;
}

function __unhex(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out.buffer;
}

function __parseUrl(u) {
  const m = /^[a-z][a-z0-9+.-]*:\\/\\/([^/?#]+)([^?#]*)(?:\\?([^#]*))?/i.exec(String(u)) || [];
  return { host: (m[1] || '').toLowerCase(), path: m[2] || '/', query: m[3] || '' };
}

// The bytes that are sent. Signed rigs build every body as a string (forms and
// multipart included), so anything else is a request with no body.
function __bodyText(b) {
  return typeof b === 'string' ? b : '';
}

function __fill(t, v) {
  return String(t).replace(/\\{([^{}]*)\\}/g, function (m, k) { return v[k] !== undefined ? v[k] : m; });
}

function __signValues(req, keyId) {
  const u = __parseUrl(req.url);
  const now = Date.now();
  const body = __bodyText(req.body);
  return {
    method: String(req.method).toUpperCase(),
    path: u.path + (u.query ? '?' + u.query : ''),
    pathOnly: u.path,
    query: u.query,
    host: u.host,
    body: body,
    bodySha256: crypto.sha256(body, 'hex'),
    bodySha256Base64: crypto.sha256(body, 'base64'),
    timestamp: String(Math.floor(now / 1000)),
    timestampMs: String(now),
    date: new Date(now).toISOString(),
    nonce: __hex(crypto.randomBytes(16)),
    keyId: keyId || '',
  };
}

function __hmacSign(req, cfg, secret, keyId) {
  const v = __signValues(req, keyId);
  const key = cfg.secretEncoding === 'base64' ? encoding.b64decode(secret)
    : cfg.secretEncoding === 'hex' ? __unhex(secret) : secret;
  v.signature = crypto.hmac(cfg.algorithm, key, __fill(cfg.stringToSign, v), cfg.signatureEncoding);
  for (const name in cfg.headers) req.headers[name] = __fill(cfg.headers[name], v);
}

function __rfc3986(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
}

function __dec(s) {
  try { return decodeURIComponent(s.replace(/\\+/g, ' ')); } catch (_) { return s; }
}

// AWS Signature Version 4.
function __sigv4Sign(req, region, service, accessKeyId, secretAccessKey, sessionToken) {
  const u = __parseUrl(req.url);
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\\.\\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = crypto.sha256(__bodyText(req.body), 'hex');
  req.headers['X-Amz-Date'] = amzDate;
  if (sessionToken) req.headers['X-Amz-Security-Token'] = sessionToken;
  if (service === 's3') req.headers['X-Amz-Content-Sha256'] = payloadHash;
  // The path is already percent-encoded once; every service but S3 wants it encoded again.
  const path = u.path || '/';
  const canonicalPath = service === 's3' ? path : path.split('/').map(__rfc3986).join('/');
  const canonicalQuery = u.query.split('&')
    .filter(function (x) { return x !== ''; })
    .map(function (pair) {
      const i = pair.indexOf('=');
      return [__rfc3986(__dec(i < 0 ? pair : pair.slice(0, i))), __rfc3986(__dec(i < 0 ? '' : pair.slice(i + 1)))];
    })
    .sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0; })
    .map(function (kv) { return kv[0] + '=' + kv[1]; })
    .join('&');
  // Host, the x-amz-* headers, and Content-Type when there is one.
  const signed = { host: u.host };
  for (const n in req.headers) {
    const l = n.toLowerCase();
    if (l.indexOf('x-amz-') === 0 || l === 'content-type') signed[l] = String(req.headers[n]).trim().replace(/\\s+/g, ' ');
  }
  const names = Object.keys(signed).sort();
  const signedHeaders = names.join(';');
  const canonicalRequest = [
    String(req.method).toUpperCase(),
    canonicalPath,
    canonicalQuery,
    names.map(function (n) { return n + ':' + signed[n] + '\\n'; }).join(''),
    signedHeaders,
    payloadHash,
  ].join('\\n');
  const scope = day + '/' + region + '/' + service + '/aws4_request';
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.sha256(canonicalRequest, 'hex')].join('\\n');
  let key = crypto.hmac('sha256', 'AWS4' + secretAccessKey, day, 'binary');
  key = crypto.hmac('sha256', key, region, 'binary');
  key = crypto.hmac('sha256', key, service, 'binary');
  key = crypto.hmac('sha256', key, 'aws4_request', 'binary');
  const signature = crypto.hmac('sha256', key, stringToSign, 'hex');
  req.headers['Authorization'] = 'AWS4-HMAC-SHA256 Credential=' + accessKeyId + '/' + scope + ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;
}
`;
