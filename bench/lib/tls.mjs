// Throwaway certificates for the mutual-TLS bench target: a CA, a server
// certificate for 127.0.0.1 and a client certificate, made with openssl into
// a temp directory once per process. Nothing is committed.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

let cached;

/** Paths (and contents) of the bench CA, server and client certificates. */
export function benchCerts() {
  if (cached) return cached;
  const dir = mkdtempSync(join(tmpdir(), "loadam-bench-tls-"));
  const ssl = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  ssl(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "2",
    "-subj",
    "/CN=loadam bench CA",
  );
  const leaf = (name, cn, ext) => {
    ssl(
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.csr`,
      "-subj",
      `/CN=${cn}`,
    );
    writeFileSync(join(dir, `${name}.ext`), ext);
    ssl(
      "x509",
      "-req",
      "-in",
      `${name}.csr`,
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-out",
      `${name}.pem`,
      "-days",
      "2",
      "-extfile",
      `${name}.ext`,
    );
  };
  leaf("server", "127.0.0.1", "subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n");
  leaf("client", "loadam bench client", "extendedKeyUsage=clientAuth\n");
  const p = (f) => join(dir, f);
  cached = {
    dir,
    ca: p("ca.pem"),
    serverCert: p("server.pem"),
    serverKey: p("server.key"),
    clientCert: p("client.pem"),
    clientKey: p("client.key"),
    read: (f) => readFileSync(f),
  };
  return cached;
}

/** fetch() over https with the bench client certificate (Node's fetch can't take one). */
export function tlsFetch(url, init = {}) {
  const c = benchCerts();
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: init.method ?? "GET",
        headers: init.headers ?? {},
        cert: c.read(c.clientCert),
        key: c.read(c.clientKey),
        ca: c.read(c.ca),
      },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          resolve(
            new Response(res.statusCode === 204 || res.statusCode === 304 ? null : body, {
              status: res.statusCode,
              headers: Object.entries(res.headers).flatMap(([k, v]) =>
                Array.isArray(v) ? v.map((x) => [k, x]) : v === undefined ? [] : [[k, String(v)]],
              ),
            }),
          );
        });
      },
    );
    req.on("error", reject);
    if (init.body !== undefined)
      req.write(typeof init.body === "string" ? init.body : String(init.body));
    req.end();
  });
}
