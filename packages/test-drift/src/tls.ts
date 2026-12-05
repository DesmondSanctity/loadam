import { readFileSync } from "node:fs";
import { request } from "node:https";

/** A client certificate for mutual TLS (PEM files). */
export interface ClientCertFiles {
  cert: string;
  key: string;
  passphrase?: string;
}

/**
 * A fetch() that presents a client certificate. Node's built-in fetch can't
 * take one, so https requests go through node:https; anything else falls
 * back to the global fetch.
 */
export function certFetch(c: ClientCertFiles): typeof fetch {
  const cert = readFileSync(c.cert);
  const key = readFileSync(c.key);
  const impl = (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.protocol !== "https:") return fetch(input, init);
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((v, k) => {
        headers[k] = v;
      });
      const body =
        init.body === undefined || init.body === null
          ? undefined
          : typeof init.body === "string"
            ? init.body
            : String(init.body);
      const req = request(
        url,
        { method: init.method ?? "GET", headers, cert, key, passphrase: c.passphrase },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (d: Buffer) => chunks.push(d));
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            const out = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (Array.isArray(v)) for (const x of v) out.append(k, x);
              else if (v !== undefined) out.set(k, String(v));
            }
            const noBody = status === 204 || status === 304 || init.method === "HEAD";
            resolve(new Response(noBody ? null : Buffer.concat(chunks), { status, headers: out }));
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      init.signal?.addEventListener("abort", () =>
        req.destroy(new Error("The operation was aborted")),
      );
      if (body !== undefined) req.write(body);
      req.end();
    });
  };
  return impl as typeof fetch;
}
