import type { IR } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { resolveAuth, resolveTokenUrl } from "../src/index.js";

const irWith = (auth: IR["auth"]) => ({ auth }) as unknown as IR;

describe("resolveTokenUrl", () => {
  it("resolves relative token URLs against the server URL", () => {
    expect(resolveTokenUrl("/oauth/token", "https://api.x.com/v1")).toBe(
      "https://api.x.com/oauth/token",
    );
    expect(resolveTokenUrl("oauth/token", "https://api.x.com/v1")).toBe(
      "https://api.x.com/v1/oauth/token",
    );
    expect(resolveTokenUrl("https://auth.x.com/t", "https://api.x.com")).toBe(
      "https://auth.x.com/t",
    );
  });
});

describe("resolveAuth", () => {
  it("builds header, query and cookie api keys from env vars", async () => {
    const auth = await resolveAuth(
      irWith([
        { id: "h", kind: "apiKey", in: "header", name: "X-API-Key" },
        { id: "q", kind: "apiKey", in: "query", name: "api_key" },
        { id: "c", kind: "apiKey", in: "cookie", name: "session" },
      ]),
      { X_API_KEY: "h1", API_KEY: "q1", SESSION: "c 1" },
      "http://x",
    );
    expect(auth.headers).toEqual({ "X-API-Key": "h1", Cookie: "session=c%201" });
    expect(auth.query).toEqual({ api_key: "q1" });
    expect(auth.missing).toEqual([]);
  });

  it("fetches an OAuth2 client-credentials token and sends it as Bearer", async () => {
    const calls: { url: string; body: string }[] = [];
    const fakeFetch = (async (url: string, init: { body: URLSearchParams }) => {
      calls.push({ url: String(url), body: String(init.body) });
      return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
    }) as unknown as typeof fetch;
    const auth = await resolveAuth(
      irWith([
        {
          id: "oauth",
          kind: "oauth2_cc",
          tokenUrl: "/oauth/token",
          clientIdEnv: "CID",
          clientSecretEnv: "CSEC",
        },
      ]),
      { CID: "id", CSEC: "secret" },
      "http://api.local/v2",
      fakeFetch,
    );
    expect(calls[0]?.url).toBe("http://api.local/oauth/token");
    expect(calls[0]?.body).toBe("grant_type=client_credentials&client_id=id&client_secret=secret");
    expect(auth.headers.Authorization).toBe("Bearer tok");
  });

  it("uses the password and refresh-token grants, with the client in a Basic header", async () => {
    const calls: { body: string; auth?: string }[] = [];
    const fakeFetch = (async (
      _url: string,
      init: { body: URLSearchParams; headers: Record<string, string> },
    ) => {
      calls.push({ body: String(init.body), auth: init.headers.authorization });
      return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
    }) as unknown as typeof fetch;
    await resolveAuth(
      irWith([
        { id: "pw", kind: "oauth2_password", tokenUrl: "/t", usernameEnv: "U", passwordEnv: "P" },
      ]),
      { U: "ada", P: "secret" },
      "http://x",
      fakeFetch,
    );
    expect(calls[0]?.body).toBe("grant_type=password&username=ada&password=secret");
    await resolveAuth(
      irWith([
        {
          id: "rt",
          kind: "oauth2_refresh",
          tokenUrl: "/t",
          refreshTokenEnv: "RT",
          clientIdEnv: "CID",
          clientSecretEnv: "CSEC",
          clientAuth: "basic",
        },
      ]),
      { RT: "r1", CID: "app", CSEC: "s" },
      "http://x",
      fakeFetch,
    );
    expect(calls[1]?.body).toBe("grant_type=refresh_token&refresh_token=r1");
    expect(calls[1]?.auth).toBe(`Basic ${Buffer.from("app:s").toString("base64")}`);
  });

  it("reports env vars that are not set", async () => {
    const auth = await resolveAuth(irWith([{ id: "b", kind: "bearer" }]), {}, "http://x");
    expect(auth.missing).toEqual(["API_TOKEN"]);
    expect(auth.headers).toEqual({});
  });
});
