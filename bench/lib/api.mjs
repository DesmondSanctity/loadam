// Ground-truth reference API engine for the loadam accuracy benchmark.
//
// A target is a small declarative description of a CRUD API. From it we:
//   1. generate the OpenAPI 3.0 spec loadam is pointed at, and
//   2. serve a stateful in-memory implementation of that API.
//
// Because we own both sides, the server knows the truth about every request
// loadam sends: was the ID in the path real, did the body reference a real
// parent, did the request succeed. That is what the benchmark scores.
//
// No dependencies: node:http(s) + node:crypto only (and the openssl CLI for the mTLS target).

import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
// The SigV4 signer loadam's drift checks use, tested against AWS's published vectors.
import { signSigV4 } from "../../packages/test-drift/dist/index.js";
import { benchCerts } from "./tls.mjs";

// ─── definition helpers ────────────────────────────────────────────────────

const OPS = ["list", "create", "read", "update", "delete"];

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Fill defaults so the rest of the engine can assume a complete resource.
 *
 * Optional planted bugs (contract benchmark only), `target.bugs`:
 *   publicOps: ["GET /x"]       skip the auth check the spec declares
 *   crash(opKey, body) → bool   answer a valid create/update with 500
 *   keepOnDelete: ["res"]       DELETE says 204 but the record stays
 *   forgetCreated: ["res"]      POST says 201 but nothing is stored
 * Response-shape bugs go through `target.mutateResponse`.
 */
export function normalize(target) {
  const byName = new Map();
  const resources = target.resources.map((r) => {
    const res = {
      ops: OPS,
      idField: "id",
      idType: "int",
      wrap: null,
      create: "body",
      listStyle: "plain", // or "links": { count, results: [{ name, url }] }
      lookupByName: false, // item routes also accept the record's `name`
      seed: 0,
      fields: {},
      parent: null,
      ...r,
    };
    res.schemaName = res.schemaName ?? cap(res.name);
    res.idParam = res.idParam ?? `${res.name}Id`;
    byName.set(res.name, res);
    return res;
  });
  for (const r of resources) {
    if (r.parent && !byName.has(r.parent.resource)) {
      throw new Error(`${target.name}: unknown parent ${r.parent.resource}`);
    }
  }
  return { ...target, resources, byName, extras: target.extras ?? [] };
}

function collectionTemplate(res, byName) {
  if (!res.parent) return `/${res.collection}`;
  const parent = byName.get(res.parent.resource);
  return `${collectionTemplate(parent, byName)}/{${res.parent.param}}/${res.collection}`;
}

function itemTemplate(res, byName) {
  return `${collectionTemplate(res, byName)}/{${res.idParam}}`;
}

/** Every operation the API exposes: { key, method, template, res, action }. */
export function operations(t) {
  const out = [];
  for (const res of t.resources) {
    const coll = collectionTemplate(res, t.byName);
    const item = itemTemplate(res, t.byName);
    for (const action of res.ops) {
      const [method, template] = {
        list: ["GET", coll],
        create: ["POST", coll],
        read: ["GET", item],
        update: ["PUT", item],
        delete: ["DELETE", item],
      }[action];
      out.push({ key: `${method} ${template}`, method, template, res, action });
    }
  }
  // Hand-written endpoints: action URLs, uploads, bulk calls.
  for (const extra of t.extras) {
    const key = `${extra.method} ${extra.template}`;
    out.push({
      key,
      method: extra.method,
      template: extra.template,
      res: null,
      action: "extra",
      extra,
    });
  }
  return out;
}

// ─── spec generation ───────────────────────────────────────────────────────

function idSchema(idType) {
  if (idType === "int") return { type: "integer", minimum: 1 };
  if (idType === "uuid") return { type: "string", format: "uuid" };
  return { type: "string", pattern: "^[a-z0-9-]+$" };
}

function fieldSchema(f, t) {
  if (f.ref) {
    const s = idSchema(t.byName.get(f.ref).idType);
    return f.description ? { ...s, description: f.description } : s;
  }
  const s = { type: f.type };
  if (f.description) s.description = f.description;
  if (f.enum) s.enum = f.enum;
  if (f.format) s.format = f.format;
  if (f.minimum !== undefined) s.minimum = f.minimum;
  // The server is JS: integers past 2^53 cannot be stored exactly, so say so.
  if (f.type === "integer") s.maximum = Number.MAX_SAFE_INTEGER;
  if (f.minLength !== undefined) s.minLength = f.minLength;
  return s;
}

function opId(action, res) {
  const plural = cap(res.collection.replace(/[^a-zA-Z0-9]/g, ""));
  return {
    list: `list${plural}`,
    create: `create${res.schemaName}`,
    read: `get${res.schemaName}`,
    update: `update${res.schemaName}`,
    delete: `delete${res.schemaName}`,
  }[action];
}

export function buildSpec(t) {
  const schemas = {};
  for (const res of t.resources) {
    const props = {};
    const required = [];
    for (const [name, f] of Object.entries(res.fields)) {
      props[name] = fieldSchema(f, t);
      if (f.required) required.push(name);
    }
    schemas[`New${res.schemaName}`] = {
      type: "object",
      properties: props,
      ...(required.length ? { required } : {}),
    };
    schemas[res.schemaName] = {
      type: "object",
      properties: { [res.idField]: idSchema(res.idType), ...props },
      required: [res.idField, ...required],
    };
  }

  const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
  const wrapItem = (res, s) =>
    res.wrap ? { type: "object", properties: { [res.wrap]: s }, required: [res.wrap] } : s;
  const wrapList = (res, s) =>
    res.wrap
      ? {
          type: "object",
          properties: { [res.wrap]: { type: "array", items: s }, total: { type: "integer" } },
          required: [res.wrap],
        }
      : { type: "array", items: s };
  const linksList = {
    type: "object",
    properties: {
      count: { type: "integer" },
      next: { type: "string", nullable: true },
      previous: { type: "string", nullable: true },
      results: { type: "array", items: ref("NamedResource") },
    },
    required: ["count", "results"],
  };
  const json = (schema) => ({ "application/json": { schema } });
  const notFound = { description: "Not found" };

  const paths = {};
  for (const op of operations(t)) {
    const { res, action } = op;
    if (action === "extra") {
      const e = op.extra;
      const o = e.operation({ ref, json });
      const params = [...op.template.matchAll(/\{(\w+)\}/g)].map((m) => ({
        name: m[1],
        in: "path",
        required: true,
        schema: idSchema(t.byName.get(e.params?.[m[1]])?.idType ?? "slug"),
      }));
      if (params.length) o.parameters = [...params, ...(o.parameters ?? [])];
      paths[op.template] ??= {};
      paths[op.template][op.method.toLowerCase()] = o;
      continue;
    }
    const params = [];
    for (const m of op.template.matchAll(/\{(\w+)\}/g)) {
      const name = m[1];
      const owner =
        name === res.idParam ? res : (t.resources.find((r) => r.idParam === name) ?? res);
      params.push({ name, in: "path", required: true, schema: idSchema(owner.idType) });
    }
    const o = { operationId: opId(action, res), tags: [res.collection] };
    if (params.length) o.parameters = params;

    if (action === "list") {
      o.responses = {
        200: {
          description: "OK",
          content: json(res.listStyle === "links" ? linksList : wrapList(res, ref(res.schemaName))),
        },
      };
      if (res.parent) o.responses[404] = notFound;
    } else if (action === "create") {
      o.requestBody = { required: true, content: json(ref(`New${res.schemaName}`)) };
      o.responses =
        res.create === "location"
          ? {
              201: {
                description: "Created",
                headers: { Location: { schema: { type: "string" }, required: true } },
              },
            }
          : { 201: { description: "Created", content: json(wrapItem(res, ref(res.schemaName))) } };
      o.responses[422] = { description: "Validation error" };
      if (res.parent) o.responses[404] = notFound;
    } else if (action === "read") {
      o.responses = {
        200: { description: "OK", content: json(wrapItem(res, ref(res.schemaName))) },
        404: notFound,
      };
    } else if (action === "update") {
      o.requestBody = { required: true, content: json(ref(`New${res.schemaName}`)) };
      o.responses = {
        200: { description: "OK", content: json(wrapItem(res, ref(res.schemaName))) },
        404: notFound,
        422: { description: "Validation error" },
      };
    } else {
      o.responses = { 204: { description: "Deleted" }, 404: notFound };
    }
    if (o.requestBody) o.responses[400] = { description: "Malformed JSON" };
    if (t.auth) o.responses[401] = { description: "Missing or invalid credentials" };
    if (t.auth?.publicOps?.includes(op.key)) o.security = [];

    paths[op.template] ??= {};
    paths[op.template][op.method.toLowerCase()] = o;
  }

  const securitySchemes = {};
  if (t.auth?.scheme === "sigv4") {
    // How API Gateway exports IAM auth.
    securitySchemes.sigv4 = {
      type: "apiKey",
      name: "Authorization",
      in: "header",
      "x-amazon-apigateway-authtype": "awsSigv4",
    };
  }
  // scheme "hmac" declares nothing: the signing recipe lives in loadam.config.json.
  if (t.auth?.scheme === "login") {
    // Not every API names its scheme: a cookie session may declare none at all.
    if (!t.auth.cookie)
      securitySchemes.bearerAuth = { type: "http", scheme: "bearer", bearerFormat: "JWT" };
    paths["/auth/login"] = {
      post: {
        operationId: "login",
        summary: "Log in",
        security: [],
        requestBody: {
          required: true,
          content: json({
            type: "object",
            required: ["email", "password"],
            properties: {
              email: { type: "string", format: "email" },
              password: { type: "string" },
            },
          }),
        },
        responses: t.auth.cookie
          ? {
              204: {
                description: "Logged in",
                headers: { "Set-Cookie": { schema: { type: "string" } } },
              },
              401: { description: "Bad credentials" },
            }
          : {
              200: {
                description: "Logged in",
                content: json({
                  type: "object",
                  properties: {
                    data: { type: "object", properties: { token: { type: "string" } } },
                  },
                }),
              },
              401: { description: "Bad credentials" },
            },
      },
    };
    paths["/auth/logout"] = {
      post: {
        operationId: "logout",
        responses: { 204: { description: "Logged out" }, 401: { description: "Not logged in" } },
      },
    };
  } else if (t.auth?.scheme === "mtls") {
    // OpenAPI 3.1 only: the spec below says 3.1.0 for this target.
    securitySchemes.clientCert = { type: "mutualTLS" };
  } else if (t.auth?.scheme === "apiKey") {
    securitySchemes.apiKeyAuth = { type: "apiKey", in: t.auth.in, name: t.auth.name };
  } else if (t.auth?.scheme === "oauth2") {
    // Relative, as many specs write it: resolved against the server URL.
    const flow = t.auth.flow ?? "clientCredentials";
    // openIdConnect names no token URL: loadam needs auth.oauth2 in the config for it.
    if (t.auth.openIdConnect)
      securitySchemes.oauth = {
        type: "openIdConnect",
        openIdConnectUrl: "/.well-known/openid-configuration",
      };
    else
      securitySchemes.oauth = {
        type: "oauth2",
        flows: {
          [flow]: {
            ...(flow === "authorizationCode" ? { authorizationUrl: "/oauth/authorize" } : {}),
            tokenUrl: "/oauth/token",
            scopes: {},
          },
        },
      };
  }
  const spec = {
    openapi: t.auth?.scheme === "mtls" ? "3.1.0" : "3.0.3",
    info: { title: t.title, version: "1.0.0" },
    // SigV4 takes its region from an API Gateway host.
    servers: [
      {
        url:
          t.auth?.scheme === "sigv4"
            ? `https://a1b2c3.execute-api.${t.auth.region}.amazonaws.com/prod`
            : "http://localhost:4010",
      },
    ],
    ...(t.auth && Object.keys(securitySchemes).length
      ? { security: [{ [Object.keys(securitySchemes)[0]]: [] }] }
      : {}),
    paths,
    components: {
      ...(t.auth && Object.keys(securitySchemes).length ? { securitySchemes } : {}),
      schemas: t.resources.some((r) => r.listStyle === "links")
        ? {
            ...schemas,
            NamedResource: {
              type: "object",
              properties: { name: { type: "string" }, url: { type: "string" } },
              required: ["name", "url"],
            },
          }
        : schemas,
    },
  };
  return t.patchSpec ? (t.patchSpec(structuredClone(spec)) ?? spec) : spec;
}

// ─── server ────────────────────────────────────────────────────────────────

function compile(template) {
  const names = [];
  const rx = template.replace(/\{(\w+)\}/g, (_m, n) => {
    names.push(n);
    return "([^/]+)";
  });
  return { rx: new RegExp(`^${rx}/?$`), names };
}

/** A spec-valid value for a seeded record. */
function seedValue(name, f, i) {
  if (f.enum) return f.enum[i % f.enum.length];
  if (f.format === "email") return `${name}${i}@example.com`;
  if (f.format === "uri") return `https://example.com/${name}/${i}`;
  if (f.type === "string") return `${name}-${i}`;
  if (f.type === "boolean") return i % 2 === 0;
  return i + 1;
}

function typeOk(value, f) {
  if (value === undefined) return !f.required;
  if (value === null) return false; // no field is declared nullable
  if (f.type === "integer" || f.type === "number") {
    // Integers past 2^53 lose precision in JS; a careful server rejects them.
    if (f.type === "integer" ? !Number.isSafeInteger(value) : !Number.isFinite(value)) return false;
    return f.minimum === undefined || value >= f.minimum;
  }
  if (f.type === "boolean") return typeof value === "boolean";
  if (f.type === "string") {
    if (typeof value !== "string") return false;
    if (f.enum && !f.enum.includes(value)) return false;
    if (f.minLength !== undefined && [...value].length < f.minLength) return false;
    if (f.format === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return false;
    if (f.format === "uri") {
      try {
        // As strict as typical server frameworks: real scheme, plain hostname.
        const u = new URL(value);
        return ["http:", "https:"].includes(u.protocol) && /^[a-z0-9.-]+$/i.test(u.hostname);
      } catch {
        return false;
      }
    }
    return true;
  }
  return true;
}

/**
 * Start the reference API. Returns { url, log, close }.
 * `log` is an array of per-request ground-truth records.
 * `minSeed` pre-populates every resource with at least that many records
 * (children under the first parent), like a live API that has data in it.
 */
export async function startServer(t, { minSeed = 0 } = {}) {
  // Static segments win over params (like real routers): /pet/findByStatus before /pet/{petId}.
  const staticness = (tpl) => tpl.split("/").filter((seg) => seg && !seg.startsWith("{")).length;
  const ops = operations(t)
    .map((op) => ({ ...op, ...compile(op.template) }))
    .sort((a, b) => staticness(b.template) - staticness(a.template));
  const store = new Map(t.resources.map((r) => [r.name, new Map()]));
  const counters = new Map(t.resources.map((r) => [r.name, 0]));
  const log = [];

  const newId = (res) => {
    const n = counters.get(res.name) + 1;
    counters.set(res.name, n);
    if (res.idType === "int") return n;
    if (res.idType === "uuid") return randomUUID();
    return `${res.name}-${n}`;
  };
  const keyOf = (v) => String(v);

  // Seed: parents first (resources are declared parent-first).
  for (const res of t.resources) {
    for (let i = 0; i < Math.max(res.seed, minSeed); i++) {
      const id = newId(res);
      const rec = { [res.idField]: id };
      for (const [name, f] of Object.entries(res.fields)) {
        if (f.ref) {
          const first = [...store.get(f.ref).values()][0];
          rec[name] = first ? first[t.byName.get(f.ref).idField] : undefined;
        } else rec[name] = seedValue(name, f, i);
      }
      if (res.parent) {
        const p = [...store.get(res.parent.resource).values()][0];
        rec.__parent = keyOf(p[t.byName.get(res.parent.resource).idField]);
      }
      store.get(res.name).set(keyOf(id), rec);
    }
  }

  const strip = (rec) => {
    const { __parent, ...rest } = rec;
    return rest;
  };

  const tokens = new Map(); // token → { user, exp (ms, 0 = never) }
  // Refresh token → user. Fresh per server start, so every bench stage starts from the configured ones.
  const refreshTokens = new Map((t.auth?.refreshTokens ?? []).map((r) => [r.token, r.user]));
  const live = (token) => {
    const rec = token && tokens.get(token);
    return !!rec && (!rec.exp || rec.exp > Date.now()) ? rec : null;
  };
  const sessionOf = (req) => {
    const a = t.auth;
    if (a.cookie) {
      const m = (req.headers.cookie ?? "").match(/(?:^|;\s*)sid=([^;]+)/);
      return live(m?.[1]);
    }
    const m = (req.headers.authorization ?? "").match(/^Bearer (.+)$/i);
    return live(m?.[1]);
  };
  const issue = (user, ttl) => {
    const exp = ttl ? Date.now() + ttl * 1000 : 0;
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    // JWT-shaped, so loadam can read `exp` from the token itself.
    const token = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: user, exp: Math.floor(exp / 1000) || undefined, jti: randomUUID() })}.sig`;
    tokens.set(token, { user, exp });
    return token;
  };
  // Signatures carry a time; like AWS, refuse ones more than 5 minutes off.
  const fresh = (ms) => Number.isFinite(ms) && Math.abs(Date.now() - ms) < 5 * 60 * 1000;
  const authorized = (req, url, entry, raw) => {
    const a = t.auth;
    if (a.scheme === "hmac") {
      // base64(HMAC-SHA256(base64-decoded secret, timestamp + METHOD + path?query + body))
      const ts = req.headers["x-timestamp"] ?? "";
      if (req.headers["x-api-key"] !== a.keyId || !fresh(Number(ts) * 1000)) return false;
      const want = createHmac("sha256", Buffer.from(a.secret, "base64"))
        .update(`${ts}${req.method}${req.url}${raw}`)
        .digest("base64");
      return req.headers["x-signature"] === want;
    }
    if (a.scheme === "sigv4") {
      const amz = String(req.headers["x-amz-date"] ?? "");
      const m = amz.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
      if (!m) return false;
      const now = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
      if (!fresh(now.getTime())) return false;
      if (a.sessionToken && req.headers["x-amz-security-token"] !== a.sessionToken) return false;
      // Recompute over what arrived, with the headers the client said it signed.
      const got = String(req.headers.authorization ?? "");
      const signedNames = (got.match(/SignedHeaders=([^,]+)/)?.[1] ?? "").split(";");
      const headers = {};
      // The signer adds X-Amz-Date and the session token itself.
      for (const n of signedNames)
        if (
          !["host", "x-amz-date", "x-amz-security-token"].includes(n) &&
          req.headers[n] !== undefined
        )
          headers[n] = req.headers[n];
      const r = {
        method: req.method,
        url: `http://${req.headers.host}${req.url}`,
        body: raw,
        headers,
      };
      signSigV4(
        { id: "sigv4", kind: "sigv4", region: a.region, service: "execute-api" },
        {
          accessKeyId: a.accessKeyId,
          secretAccessKey: a.secretAccessKey,
          sessionToken: a.sessionToken,
        },
        r,
        { now },
      );
      return got === r.headers.Authorization;
    }
    if (a.scheme === "login") {
      const s = sessionOf(req);
      if (s) entry.user = s.user;
      return !!s;
    }
    if (a.scheme === "apiKey") {
      const got =
        a.in === "header" ? req.headers[a.name.toLowerCase()] : url.searchParams.get(a.name);
      return got === a.value;
    }
    if (a.scheme === "oauth2") {
      const m = (req.headers.authorization ?? "").match(/^Bearer (.+)$/i);
      const s = live(m?.[1]);
      if (s && a.flow && a.flow !== "clientCredentials") entry.user = s.user;
      return !!s;
    }
    return true;
  };
  const carriesCreds = (req, url) =>
    !!(req.headers.authorization || req.headers.cookie || req.headers["x-api-key"]) ||
    [...url.searchParams.keys()].some((k) => /token|key/i.test(k));

  const findItem = (res, v) => {
    const byId = store.get(res.name).get(v);
    if (byId || !res.lookupByName) return byId ?? null;
    return [...store.get(res.name).values()].find((r) => r.name === v) ?? null;
  };

  // Adds a new record (mutates and returns it).
  const insert = (res, rec, parentKey) => {
    rec[res.idField] = newId(res);
    if (res.parent) rec.__parent = parentKey;
    store.get(res.name).set(keyOf(rec[res.idField]), rec);
    return rec;
  };

  const validateFields = (res, body, entry) => {
    const errors = [];
    if (!body || typeof body !== "object" || Array.isArray(body)) return ["body must be an object"];
    for (const [name, f] of Object.entries(res.fields)) {
      if (!typeOk(body[name], f)) errors.push(`${name}: bad or missing`);
      if (f.ref && body[name] !== undefined && body[name] !== null) {
        const real = store.get(f.ref).has(keyOf(body[name]));
        entry.fks.push({ field: name, value: body[name], real });
        if (!real) errors.push(`${name}: unknown ${f.ref}`);
      }
    }
    return errors;
  };

  const handler = (req, resp) => {
    // Whole, then decoded: a chunk boundary can split a multi-byte character.
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url, "http://x");
      const match = ops
        .map((op) => ({ op, m: op.method === req.method && url.pathname.match(op.rx) }))
        .find((x) => x.m);
      const entry = {
        method: req.method,
        path: url.pathname,
        op: null,
        status: 0,
        pathIds: [],
        fks: [],
      };
      log.push(entry);

      const send = (realStatus, body, headers = {}, contentType = "application/json") => {
        let status = realStatus;
        let out = body;
        let ct = body === undefined ? undefined : contentType;
        if (t.mutateResponse && entry.op) {
          const r = t.mutateResponse(entry.op, status, body);
          if (r) {
            status = r.status;
            out = r.body;
            ct = r.contentType ?? ct;
          }
        }
        entry.status = status;
        const h = { ...headers };
        if (out !== undefined) h["content-type"] = ct;
        resp.writeHead(status, h);
        resp.end(
          out === undefined
            ? undefined
            : ct === "application/json"
              ? JSON.stringify(out)
              : String(out),
        );
      };

      // OAuth2 token endpoint (not part of the spec's paths). Grants: client_credentials,
      // password (t.auth.users), refresh_token (t.auth.refreshTokens, rotated when t.auth.rotate).
      if (t.auth?.scheme === "oauth2" && req.method === "POST" && url.pathname === "/oauth/token") {
        entry.op = "__token";
        const form = new URLSearchParams(raw);
        const basic = (req.headers.authorization ?? "").match(/^Basic (.+)$/i);
        const [bid, bsecret] = basic
          ? Buffer.from(basic[1], "base64").toString().split(":").map(decodeURIComponent)
          : [];
        const id = form.get("client_id") ?? bid;
        const secret = form.get("client_secret") ?? bsecret;
        const a = t.auth;
        const grant = form.get("grant_type");
        const want = {
          clientCredentials: "client_credentials",
          password: "password",
          authorizationCode: "refresh_token",
        }[a.flow ?? "clientCredentials"];
        if (grant !== want) return send(400, { error: "unsupported_grant_type" });
        // clientAuth "basic": the client must authenticate with HTTP Basic, never in the body.
        if (a.basicClientAuth && (!basic || form.has("client_secret")))
          return send(401, { error: "invalid_client" });
        // A public client (no clientSecret configured) only has to name itself.
        if (id !== a.clientId || (a.clientSecret !== undefined && secret !== a.clientSecret))
          return send(401, { error: "invalid_client" });
        let user = id;
        let refresh;
        if (grant === "password") {
          const u = a.users.find(
            (x) => x.username === form.get("username") && x.password === form.get("password"),
          );
          if (!u) return send(400, { error: "invalid_grant" });
          user = u.username;
        } else if (grant === "refresh_token") {
          const old = form.get("refresh_token");
          user = refreshTokens.get(old);
          if (!user) return send(400, { error: "invalid_grant" });
          if (a.rotate) {
            refreshTokens.delete(old);
            refresh = `rt-${randomUUID()}`;
            refreshTokens.set(refresh, user);
          }
        }
        entry.user = grant === "client_credentials" ? undefined : user;
        const ttl = a.ttl ?? 3600;
        const token = `tok-${randomUUID()}`;
        tokens.set(token, { user, exp: Date.now() + ttl * 1000 });
        return send(200, {
          access_token: token,
          token_type: "Bearer",
          expires_in: ttl,
          ...(refresh ? { refresh_token: refresh } : {}),
        });
      }

      // Login endpoint: users from t.auth.users ([{ email, password }]).
      if (t.auth?.scheme === "login" && req.method === "POST" && url.pathname === "/auth/login") {
        entry.op = "__login";
        let body = {};
        try {
          body = JSON.parse(raw || "{}");
        } catch {}
        if (!body || typeof body !== "object") body = {};
        const user = t.auth.users.find(
          (u) => u.email === body.email && u.password === body.password,
        );
        entry.user = user?.email;
        if (!user) return send(401, { error: "bad credentials" });
        if (t.auth.cookie) {
          // An opaque session id, like most frameworks issue: the expiry is only in Max-Age.
          const sid = randomUUID();
          tokens.set(sid, {
            user: user.email,
            exp: t.auth.ttl ? Date.now() + t.auth.ttl * 1000 : 0,
          });
          const maxAge = t.auth.ttl ? `; Max-Age=${t.auth.ttl}` : "";
          return send(204, undefined, { "set-cookie": `sid=${sid}; Path=/; HttpOnly${maxAge}` });
        }
        const token = issue(user.email, t.auth.ttl);
        return send(200, { data: { token } });
      }
      if (t.auth?.scheme === "login" && req.method === "POST" && url.pathname === "/auth/logout") {
        entry.op = "__logout";
        const s = sessionOf(req);
        // Logging out needs a session, like any other gated call.
        if (!s) return send(401, { error: "unauthorized" });
        for (const [k, v] of tokens) if (v === s) tokens.delete(k);
        return send(204);
      }
      // Other methods on the login routes: 405, like real routers.
      if (t.auth?.scheme === "login" && /^\/auth\/log(in|out)$/.test(url.pathname))
        return send(405, { error: "method not allowed" }, { allow: "POST" });

      if (!match) {
        // Known path, undeclared method → 405 with Allow, like real routers.
        const allow = [
          ...new Set(ops.filter((op) => url.pathname.match(op.rx)).map((op) => op.method)),
        ];
        if (allow.length)
          return send(405, { error: "method not allowed" }, { allow: allow.join(", ") });
        return send(404, { error: "no route" });
      }
      const { op, m } = match;
      entry.op = op.key;

      const bugs = t.bugs ?? {};
      if (t.auth?.publicOps?.includes(op.key)) {
        if (carriesCreds(req, url)) entry.leakedCreds = true;
      } else if (t.auth && !bugs.publicOps?.includes(op.key) && !authorized(req, url, entry, raw)) {
        entry.authRejected = true;
        return send(401, { error: "unauthorized" });
      }
      const { res, action } = op;
      const params = Object.fromEntries(op.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));

      if (action === "extra") {
        const e = op.extra;
        const records = {};
        for (const [param, resName] of Object.entries(e.params ?? {})) {
          const rec = findItem(t.byName.get(resName), params[param]);
          entry.pathIds.push({ param, value: params[param], real: !!rec });
          if (!rec) return send(404, { error: "not found" });
          records[param] = rec;
        }
        let json;
        try {
          json = raw ? JSON.parse(raw) : undefined;
        } catch {
          json = undefined;
        }
        const r = e.handle({
          query: url.searchParams,
          raw,
          contentType: (req.headers["content-type"] ?? "").split(";")[0].trim(),
          json,
          records,
          items: (resName) => [...store.get(resName).values()].map(strip),
          validate: (resName, obj) => validateFields(t.byName.get(resName), obj, entry),
          create: (resName, obj) => strip(insert(t.byName.get(resName), obj, null)),
        });
        if (r.status >= 400 && r.status < 500 && r.status !== 404)
          entry.validation = [r.reason ?? String(r.status)];
        return send(r.status, r.body, r.headers, r.contentType);
      }

      // Resolve the parent chain from the path; every path id is checked.
      let parentKey = null;
      let ok = true;
      const chain = [];
      for (let r = res; r.parent; r = t.byName.get(r.parent.resource)) chain.unshift(r);
      for (const r of chain) {
        const parentRes = t.byName.get(r.parent.resource);
        const v = params[r.parent.param];
        const rec = store.get(parentRes.name).get(v);
        const real = !!rec && (parentRes.parent ? rec.__parent === parentKey : true);
        entry.pathIds.push({ param: r.parent.param, value: v, real });
        if (!real) ok = false;
        parentKey = v;
      }
      let item = null;
      if (["read", "update", "delete"].includes(action)) {
        const v = params[res.idParam];
        item = findItem(res, v);
        const real = !!item && (res.parent ? item.__parent === parentKey : true);
        entry.pathIds.push({ param: res.idParam, value: v, real });
        if (!real) ok = false;
      }
      if (!ok) return send(404, { error: "not found" });

      const wrapItem = (rec) => (res.wrap ? { [res.wrap]: strip(rec) } : strip(rec));

      if (action === "list") {
        const all = [...store.get(res.name).values()].filter(
          (r) => !res.parent || r.__parent === parentKey,
        );
        const items = all.map(strip);
        if (res.listStyle === "links") {
          const base = `http://${req.headers.host}${url.pathname.replace(/\/$/, "")}`;
          const results = items.map((r) => ({ name: r.name, url: `${base}/${r[res.idField]}/` }));
          return send(200, { count: results.length, next: null, previous: null, results });
        }
        return send(200, res.wrap ? { [res.wrap]: items, total: items.length } : items);
      }
      if (action === "read") return send(200, wrapItem(item));
      if (action === "delete") {
        if (!bugs.keepOnDelete?.includes(res.name))
          store.get(res.name).delete(keyOf(item[res.idField]));
        return send(204);
      }

      // create / update: validate the body.
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        return send(400, { error: "invalid json" });
      }
      if (!body || typeof body !== "object" || Array.isArray(body))
        return send(422, { error: "body must be an object" });
      if (bugs.crash?.(op.key, body)) return send(500, { error: "internal error" });
      const errors = validateFields(res, body, entry);
      if (errors.length) {
        entry.validation = errors;
        return send(422, { errors });
      }

      const rec = { ...(item ?? {}) };
      for (const name of Object.keys(res.fields))
        if (body[name] !== undefined) rec[name] = body[name];
      if (action === "update") {
        store.get(res.name).set(keyOf(item[res.idField]), rec);
        return send(200, wrapItem(rec));
      }
      insert(res, rec, parentKey);
      const id = rec[res.idField];
      if (bugs.forgetCreated?.includes(res.name)) store.get(res.name).delete(keyOf(id));
      if (res.create === "location") {
        return send(201, undefined, {
          location: `${url.pathname}/${encodeURIComponent(String(id))}`,
        });
      }
      return send(201, wrapItem(rec));
    });
  };

  // mTLS target: https, and the handshake fails without a client certificate the CA signed.
  const tls = t.auth?.scheme === "mtls" ? benchCerts() : null;
  const server = tls
    ? createHttpsServer(
        {
          cert: tls.read(tls.serverCert),
          key: tls.read(tls.serverKey),
          ca: tls.read(tls.ca),
          requestCert: true,
          rejectUnauthorized: true,
        },
        handler,
      )
    : createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    url: `${tls ? "https" : "http"}://127.0.0.1:${port}`,
    log,
    close: () => new Promise((r) => server.close(r)),
  };
}
