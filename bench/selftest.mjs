#!/usr/bin/env node
// Proves the benchmark is fair: a hand-written "ideal client" that threads
// real IDs must get a 2xx on every smoke-target operation, and the planted
// drift must actually be observable. If this fails, the benchmark is wrong,
// not loadam.

import { signHmac, signSigV4 } from "../packages/test-drift/dist/index.js";
import { buildSpec, normalize, operations, startServer } from "./lib/api.mjs";
import { tlsFetch } from "./lib/tls.mjs";
import { targets } from "./targets.mjs";

function sampleBody(res, t, ids) {
  const body = {};
  for (const [name, f] of Object.entries(res.fields)) {
    if (f.ref) body[name] = ids[f.ref];
    else if (f.enum) body[name] = f.enum[0];
    else if (f.format === "email") body[name] = "a@example.com";
    else if (f.format === "uri") body[name] = "https://example.com/x";
    else if (f.type === "string") body[name] = "x";
    else if (f.type === "integer" || f.type === "number") body[name] = 1;
  }
  return body;
}

async function authHeaders(t, url) {
  if (t.auth?.scheme === "apiKey") return { [t.auth.name]: t.auth.value };
  if (t.auth?.scheme === "login") {
    const u = t.auth.users[0];
    const r = await fetch(`${url}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: u.email, password: u.password }),
    });
    if (t.auth.cookie) return { cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] };
    return { authorization: `Bearer ${(await r.json()).data.token}` };
  }
  if (t.auth?.scheme === "oauth2") {
    const a = t.auth;
    const grant =
      a.flow === "password"
        ? { grant_type: "password", username: a.users[0].username, password: a.users[0].password }
        : a.flow === "authorizationCode"
          ? { grant_type: "refresh_token", refresh_token: a.refreshTokens[0].token }
          : { grant_type: "client_credentials" };
    const basic = a.basicClientAuth
      ? {
          authorization: `Basic ${Buffer.from(`${a.clientId}:${a.clientSecret}`).toString("base64")}`,
        }
      : {};
    const r = await fetch(`${url}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...basic },
      body: new URLSearchParams({
        ...grant,
        ...(a.basicClientAuth
          ? {}
          : {
              client_id: a.clientId,
              ...(a.clientSecret ? { client_secret: a.clientSecret } : {}),
            }),
      }),
    });
    return { authorization: `Bearer ${(await r.json()).access_token}` };
  }
  return {};
}

/** Sign a request the way the target's API expects (HMAC or SigV4). */
function sign(t, req) {
  const a = t.auth;
  if (a?.scheme === "hmac") {
    const c = t.config.auth.signing;
    signHmac(
      { id: "signing", kind: "hmac", algorithm: "sha256", ...c },
      { secret: a.secret, keyId: a.keyId },
      req,
    );
  } else if (a?.scheme === "sigv4") {
    signSigV4(
      { id: "sigv4", kind: "sigv4", region: a.region, service: "execute-api" },
      {
        accessKeyId: a.accessKeyId,
        secretAccessKey: a.secretAccessKey,
        sessionToken: a.sessionToken,
      },
      req,
    );
  }
}

async function idealRun(t, url) {
  const ids = {};
  const auth = await authHeaders(t, url);
  // The owner of {p} is the op's own resource, else a parent with that param name.
  const pathFor = (op) =>
    op.template.replace(/\{(\w+)\}/g, (_m, p) => {
      const owner =
        op.res && op.res.idParam === p ? op.res : t.resources.find((r) => r.idParam === p);
      return encodeURIComponent(String(ids[owner.name]));
    });
  const get = t.auth?.scheme === "mtls" ? tlsFetch : fetch;
  const send = async (method, path, body, contentType = "application/json") => {
    const payload =
      body === undefined
        ? undefined
        : contentType === "application/json"
          ? JSON.stringify(body)
          : body;
    const req = {
      method,
      url: url + path,
      body: typeof payload === "string" ? payload : undefined,
      headers: { ...auth, ...(body !== undefined ? { "content-type": contentType } : {}) },
    };
    sign(t, req);
    const r = await get(req.url, { method, headers: req.headers, body: payload });
    const text = await r.text();
    const isJson = (r.headers.get("content-type") ?? "").includes("json");
    return {
      status: r.status,
      json: text && isJson ? JSON.parse(text) : undefined,
      location: r.headers.get("location"),
    };
  };
  const call = (op, body) => send(op.method, pathFor(op), body);
  const unwrap = (res, v) => (res.wrap ? v[res.wrap] : v);
  const ops = operations(t);
  const byRes = (res, action) => ops.find((o) => o.res === res && o.action === action);

  for (const res of t.resources) {
    const list = byRes(res, "list");
    if (list) {
      const r = await call(list);
      if (res.listStyle === "links") {
        const first = r.json?.results?.[0];
        if (first) ids[res.name] = first.url.replace(/\/$/, "").split("/").pop();
      } else {
        const items = unwrap(res, r.json);
        if (items?.length) ids[res.name] = items[0][res.idField];
      }
    }
    const create = byRes(res, "create");
    if (create) {
      const r = await call(create, sampleBody(res, t, ids));
      if (res.create === "location")
        ids[res.name] = decodeURIComponent(r.location.split("/").pop());
      else ids[res.name] = unwrap(res, r.json)[res.idField];
    }
    for (const action of ["read", "update"]) {
      const op = byRes(res, action);
      if (op) await call(op, action === "update" ? sampleBody(res, t, ids) : undefined);
    }
  }
  for (const op of ops.filter((o) => o.action === "extra")) {
    const ex = op.extra.example(ids);
    await send(ex.method ?? op.method, ex.path, ex.body, ex.contentType);
  }
  for (const res of [...t.resources].reverse()) {
    const del = byRes(res, "delete");
    if (del) await call(del);
  }
}

let failed = false;
for (const raw of targets) {
  const t = normalize(raw);
  buildSpec(t); // must not throw
  const server = await startServer(t);
  await idealRun(t, server.url);
  await server.close();
  const ops = operations(t);
  if (t.smoke) {
    const bad = ops.filter(
      (o) => !server.log.some((e) => e.op === o.key && e.status >= 200 && e.status < 300),
    );
    if (bad.length) {
      failed = true;
      console.log(
        `✗ ${t.name}: ideal client could not get a 2xx on ${bad.map((o) => o.key).join(", ")}`,
      );
    } else console.log(`✓ ${t.name}: all ${ops.length} ops reachable with a 2xx`);
  }
  if (t.drift) {
    // Each planted drift op must have been answered by a mutated response.
    const hit = t.drift.filter((d) => server.log.some((e) => e.op === d.op));
    if (hit.length !== t.drift.length) {
      failed = true;
      console.log(`✗ ${t.name}: planted drift not reachable`);
    } else console.log(`✓ ${t.name}: all ${t.drift.length} planted drifts reachable`);
  }
}
process.exit(failed ? 1 : 0);
