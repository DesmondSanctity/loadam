// Throwaway certificates for the mutual-TLS bench target: a CA, a server
// certificate for 127.0.0.1 and a client certificate, made with openssl into
// a temp directory once per process. Nothing is committed.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

let cached;

/** Passphrase of the bench's encrypted copy of the client key. */
export const KEY_PASS = "bench-key-pass"; // ggignore: throwaway key made at bench start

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
    // Python 3.13 verifies strictly: a CA needs these extensions.
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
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
  const ids =
    "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\nkeyUsage=critical,digitalSignature,keyEncipherment\n";
  leaf("server", "127.0.0.1", `subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n${ids}`);
  leaf("client", "loadam bench client", `extendedKeyUsage=clientAuth\n${ids}`);
  // The same client key, encrypted as PKCS#8 (what OpenSSL 3 writes by default).
  ssl(
    "pkcs8",
    "-topk8",
    "-in",
    "client.key",
    "-v2",
    "aes-256-cbc",
    "-passout",
    `pass:${KEY_PASS}`,
    "-out",
    "client.enc.key",
  );
  // And in the older encrypted PEM format, the only encrypted key k6 itself reads.
  ssl(
    "rsa",
    "-in",
    "client.key",
    "-aes256",
    "-traditional",
    "-passout",
    `pass:${KEY_PASS}`,
    "-out",
    "client.legacy.key",
  );
  const p = (f) => join(dir, f);
  cached = {
    dir,
    ca: p("ca.pem"),
    serverCert: p("server.pem"),
    serverKey: p("server.key"),
    clientCert: p("client.pem"),
    clientKey: p("client.key"),
    clientKeyEncrypted: p("client.enc.key"),
    clientKeyLegacy: p("client.legacy.key"),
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
