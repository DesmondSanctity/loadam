import { createHmac } from "node:crypto";
import type { AuthProfile } from "@loadam/core";
import { describe, expect, it } from "vitest";
import { signHmac, signSigV4, signerFor, signingValues } from "../src/index.js";

type Hmac = Extract<AuthProfile, { kind: "hmac" }>;
type SigV4 = Extract<AuthProfile, { kind: "sigv4" }>;

const hmac = (over: Partial<Hmac> = {}): Hmac => ({
  id: "signing",
  kind: "hmac",
  secretEnv: "S",
  algorithm: "sha256",
  secretEncoding: "utf8",
  signatureEncoding: "hex",
  stringToSign: "{body}",
  headers: { "X-Signature": "{signature}" },
  ...over,
});

const sigv4 = (region: string, service: string): SigV4 => ({
  id: "sigv4",
  kind: "sigv4",
  region,
  service,
  accessKeyIdEnv: "AWS_ACCESS_KEY_ID",
  secretAccessKeyEnv: "AWS_SECRET_ACCESS_KEY",
  sessionTokenEnv: "AWS_SESSION_TOKEN",
});

// AWS's documented example credentials, not a real key.
const AWS_EXAMPLE = {
  accessKeyId: "AKIDEXAMPLE", // ggignore: AWS documentation example key
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", // ggignore: AWS documentation example key
};
const AWS_DATE = new Date("2015-08-30T12:36:00Z");

describe("HMAC signing", () => {
  it("matches RFC 4231 test case 2", () => {
    const req = {
      method: "POST",
      url: "http://x/",
      body: "what do ya want for nothing?",
      headers: {},
    };
    signHmac(hmac(), { secret: "Jefe" }, req); // ggignore: RFC 4231 test vector
    expect(req.headers).toEqual({
      "X-Signature": "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    });
  });

  it("fills the template from the request, once per request", () => {
    const req = {
      method: "post",
      url: "http://api.test:8080/v1/orders?b=2&a=1",
      body: '{"qty":1}',
      headers: {} as Record<string, string>,
    };
    const opts = { now: new Date(1_700_000_000_123), nonce: "n1" };
    const v = signingValues(req, "key-1", opts);
    expect(v).toMatchObject({
      method: "POST",
      path: "/v1/orders?b=2&a=1",
      pathOnly: "/v1/orders",
      query: "b=2&a=1",
      host: "api.test:8080",
      timestamp: "1700000000",
      timestampMs: "1700000000123",
      date: "2023-11-14T22:13:20.123Z",
      nonce: "n1",
      keyId: "key-1",
    });
    signHmac(
      hmac({
        stringToSign: "{timestamp}{method}{path}{body}",
        secretEncoding: "base64",
        signatureEncoding: "base64",
        headers: { "X-Ts": "{timestamp}", "X-Key": "{keyId}", "X-Sig": "{signature}" },
      }),
      { secret: Buffer.from("s3cret").toString("base64"), keyId: "key-1" }, // ggignore: test value, not a real secret
      req,
      opts,
    );
    const expected = createHmac("sha256", "s3cret") // ggignore: test value, not a real secret
      .update('1700000000POST/v1/orders?b=2&a=1{"qty":1}')
      .digest("base64");
    expect(req.headers).toEqual({ "X-Ts": "1700000000", "X-Key": "key-1", "X-Sig": expected });
  });
});

describe("SigV4 signing", () => {
  it("matches the AWS test suite's get-vanilla request", () => {
    const req = { method: "GET", url: "https://example.amazonaws.com/", headers: {} };
    signSigV4(sigv4("us-east-1", "service"), AWS_EXAMPLE, req, { now: AWS_DATE });
    expect(req.headers).toEqual({
      "X-Amz-Date": "20150830T123600Z",
      Authorization:
        "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    });
  });

  it("matches AWS's documented IAM ListUsers example", () => {
    const req = {
      method: "GET",
      url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" } as Record<
        string,
        string
      >,
    };
    signSigV4(sigv4("us-east-1", "iam"), AWS_EXAMPLE, req, { now: AWS_DATE });
    expect(req.headers.Authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7",
    );
  });

  it("signs the session token, and S3's payload hash", () => {
    const req = {
      method: "PUT",
      url: "https://b.s3.amazonaws.com/k",
      body: "x",
      headers: {} as Record<string, string>,
    };
    signSigV4(sigv4("us-east-1", "s3"), { ...AWS_EXAMPLE, sessionToken: "tok" }, req, {
      now: AWS_DATE,
    });
    expect(req.headers["X-Amz-Security-Token"]).toBe("tok");
    expect(req.headers["X-Amz-Content-Sha256"]).toBe(
      "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881",
    );
    expect(req.headers.Authorization).toContain(
      "SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token,",
    );
  });
});

describe("signerFor", () => {
  it("reports missing env vars and signs when they're set", () => {
    expect(signerFor(hmac({ keyIdEnv: "K" }), {}).missing).toEqual(["S", "K"]);
    expect(signerFor(sigv4("us-east-1", "execute-api"), {}).missing).toEqual([
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
    ]);
    const s = signerFor(hmac(), { S: "Jefe" }); // ggignore: RFC 4231 test vector
    const req = { method: "GET", url: "http://x/", headers: {} as Record<string, string> };
    s.sign?.(req);
    expect(req.headers["X-Signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(signerFor({ id: "b", kind: "bearer" }, {})).toEqual({ missing: [] });
  });
});
