// Benchmark targets. Each one isolates an API shape that real specs have and
// that loadam must handle to be accurate. A perfect tool scores 100% on every
// smoke target and finds exactly the planted drift (and nothing else).
//
//   smoke: true  → score the k6 smoke run (every op should get a 2xx)
//   drift: [...] → the drift findings that SHOULD be reported, as
//                  { op: "METHOD /template", kind }. Any other finding is a
//                  false positive. Targets without `drift` expect zero findings.

// A multipart upload on a signed API. The signature covers the body, so the
// client must sign the exact multipart bytes it sends, boundary and all.
const signedUpload = {
  method: "POST",
  template: "/attachments",
  operation: ({ json }) => ({
    operationId: "uploadAttachment",
    requestBody: {
      content: {
        "multipart/form-data": {
          schema: {
            type: "object",
            required: ["note", "file"],
            properties: {
              note: { type: "string" },
              file: { type: "string", format: "binary" },
            },
          },
        },
      },
    },
    responses: {
      201: {
        description: "Stored",
        content: json({ type: "object", properties: { bytes: { type: "integer" } } }),
      },
      400: { description: "Not a multipart body with a file" },
    },
  }),
  handle: ({ contentType, raw }) => {
    if (contentType !== "multipart/form-data")
      return {
        status: 400,
        body: { error: `got ${contentType}` },
        reason: `sent ${contentType || "no content-type"}`,
      };
    if (!/name="file"; filename=/.test(raw) || !/name="note"/.test(raw))
      return { status: 400, body: { error: "need note and file parts" }, reason: "missing parts" };
    return { status: 201, body: { bytes: raw.length } };
  },
  example: () => ({
    method: "POST",
    path: "/attachments",
    body: '--b0\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n--b0\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\nContent-Type: application/octet-stream\r\n\r\nbytes\r\n--b0--\r\n',
    contentType: "multipart/form-data; boundary=b0",
  }),
};

export const targets = [
  {
    name: "petstore",
    title: "Petstore",
    tests: "Baseline: flat CRUD, integer `id`, plain JSON bodies.",
    smoke: true,
    resources: [
      {
        name: "pet",
        collection: "pets",
        fields: {
          name: { type: "string", required: true },
          tag: { type: "string" },
          status: { type: "string", enum: ["available", "sold"] },
        },
      },
    ],
  },
  {
    name: "accounts",
    title: "Accounts",
    tests: "UUID ids in a field named `uuid`; responses wrapped in `{ data }`.",
    smoke: true,
    resources: [
      {
        name: "user",
        collection: "users",
        idField: "uuid",
        idType: "uuid",
        wrap: "data",
        fields: {
          email: { type: "string", format: "email", required: true },
          displayName: { type: "string" },
        },
      },
    ],
  },
  {
    name: "blog",
    title: "Blog",
    tests:
      "Nested resources (/authors/{authorId}/posts/{postId}) and a body foreign key (comment.postId).",
    smoke: true,
    resources: [
      {
        name: "author",
        collection: "authors",
        fields: { name: { type: "string", required: true } },
      },
      {
        name: "post",
        collection: "posts",
        parent: { resource: "author", param: "authorId" },
        fields: { title: { type: "string", required: true }, body: { type: "string" } },
      },
      {
        name: "comment",
        collection: "comments",
        fields: {
          postId: { ref: "post", required: true },
          text: { type: "string", required: true },
        },
      },
    ],
  },
  {
    name: "orders",
    title: "Orders",
    tests:
      "Create returns 201 + Location header with no body; FK field not named <kind>Id (order.buyer, described as the customer).",
    smoke: true,
    resources: [
      {
        name: "customer",
        collection: "customers",
        create: "location",
        fields: { name: { type: "string", required: true } },
      },
      {
        name: "order",
        collection: "orders",
        create: "location",
        fields: {
          // Name doesn't say "customer"; the description does (common in real specs).
          buyer: { ref: "customer", required: true, description: "The customer placing the order" },
          quantity: { type: "integer", minimum: 1, required: true },
        },
      },
    ],
  },
  {
    name: "ledger",
    title: "Ledger",
    tests:
      "References nothing can infer (transfer.from / transfer.to → Account), corrected by loadam.config.json.",
    smoke: true,
    // Written next to the spec as loadam.config.json before loadam runs.
    config: { refs: { "Transfer.from": "Account", "Transfer.to": "Account" } },
    resources: [
      {
        name: "account",
        collection: "accounts",
        fields: { owner: { type: "string", required: true } },
      },
      {
        name: "transfer",
        collection: "transfers",
        ops: ["list", "create", "read"],
        fields: {
          from: { ref: "account", required: true },
          to: { ref: "account", required: true },
          amount: { type: "integer", minimum: 1, required: true },
        },
      },
    ],
  },
  {
    name: "vault",
    title: "Vault",
    tests: "Every route needs an API key header; the key comes from the env var loadam names.",
    smoke: true,
    auth: { scheme: "apiKey", in: "header", name: "X-API-Key", value: "k-123" },
    // What a user would export after reading loadam's "required env vars" output.
    env: { X_API_KEY: "k-123" },
    resources: [
      {
        name: "secret",
        collection: "secrets",
        fields: { label: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "tokens",
    title: "Tokens",
    tests:
      "OAuth2 client credentials with a relative tokenUrl: fetch a token, then send it as Bearer.",
    smoke: true,
    auth: { scheme: "oauth2", clientId: "bench-client", clientSecret: "bench-secret", ttl: 8 },
    env: { OAUTH_CLIENT_ID: "bench-client", OAUTH_CLIENT_SECRET: "bench-secret" },
    // Tokens last 8s: a load run only stays free of 401s if loadam fetches new ones.
    load: true,
    badEnv: { OAUTH_CLIENT_SECRET: "wrong" }, // ggignore: deliberately wrong fake secret
    resources: [
      {
        name: "invoice",
        collection: "invoices",
        fields: { total: { type: "integer", minimum: 1, required: true } },
      },
    ],
  },
  {
    name: "password",
    title: "Password",
    tests:
      "OAuth2 password grant (a public client: client id, no secret) with 8s tokens. loadam must swap the username and password for tokens and keep them fresh under load.",
    smoke: true,
    load: true,
    auth: {
      scheme: "oauth2",
      flow: "password",
      clientId: "bench-app",
      ttl: 8,
      users: [{ username: "cy@example.com", password: "pw-cy" }], // ggignore: fake credentials for the in-process mock API
    },
    env: {
      OAUTH_USERNAME: "cy@example.com",
      OAUTH_PASSWORD: "pw-cy", // ggignore: fake credentials for the in-process mock API
      OAUTH_CLIENT_ID: "bench-app",
    },
    badEnv: { OAUTH_PASSWORD: "wrong" }, // ggignore: fake credentials for the in-process mock API
    resources: [
      {
        name: "ticket",
        collection: "tickets",
        fields: { title: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "refresh",
    title: "Refresh",
    tests:
      "Authorization-code OAuth2: loadam gets one refresh token per user (as from a browser login) and must swap it for 8s access tokens. The server rotates refresh tokens, so each VU has to keep the new one, and the preflight check's rotation must reach the VU that shares its user.",
    smoke: true,
    load: true,
    auth: {
      scheme: "oauth2",
      flow: "authorizationCode",
      clientId: "bench-app",
      clientSecret: "bench-secret",
      ttl: 8,
      rotate: true,
      refreshTokens: Array.from({ length: 10 }, (_, i) => ({
        token: `rt-seed-${i + 1}`,
        user: `user${i + 1}@example.com`,
      })),
    },
    // diff and the contract suite use the first user's token; k6 VUs use the CSV.
    env: {
      OAUTH_REFRESH_TOKEN: "rt-seed-1", // ggignore: fake credentials for the in-process mock API
      OAUTH_CLIENT_ID: "bench-app",
      OAUTH_CLIENT_SECRET: "bench-secret", // ggignore: fake credentials for the in-process mock API
    },
    users: `OAUTH_REFRESH_TOKEN\n${Array.from({ length: 10 }, (_, i) => `rt-seed-${i + 1}`).join("\n")}\n`,
    badEnv: { OAUTH_REFRESH_TOKEN: "rt-revoked" },
    resources: [
      {
        name: "doc",
        collection: "docs",
        fields: { title: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "oidc",
    title: "OpenID Connect",
    tests:
      "An openIdConnect scheme (no token URL in the spec) whose token endpoint only accepts the client in an HTTP Basic header. loadam must take the token URL, grant and client auth from auth.oauth2 in loadam.config.json.",
    smoke: true,
    load: true,
    auth: {
      scheme: "oauth2",
      openIdConnect: true,
      basicClientAuth: true,
      clientId: "bench-oidc",
      clientSecret: "oidc-secret", // ggignore: fake secret for the in-process mock API
      ttl: 8,
    },
    config: {
      auth: {
        oauth2: { grant: "client_credentials", tokenUrl: "/oauth/token", clientAuth: "basic" },
      },
    },
    env: { OAUTH_CLIENT_ID: "bench-oidc", OAUTH_CLIENT_SECRET: "oidc-secret" }, // ggignore: fake credentials for the in-process mock API
    badEnv: { OAUTH_CLIENT_SECRET: "wrong" }, // ggignore: deliberately wrong fake secret
    resources: [
      {
        name: "report",
        collection: "reports",
        fields: { title: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "mtls",
    title: "Client certificate",
    tests:
      "An HTTPS API that refuses connections without a client certificate (mutualTLS in an OpenAPI 3.1 spec). loadam must send the certificate on every connection under load, and stop with exit 2 before any load when there is none.",
    smoke: true,
    load: true,
    auth: { scheme: "mtls" },
    resources: [
      {
        name: "device",
        collection: "devices",
        fields: { serial: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "mtlskey",
    title: "Encrypted client key",
    tests:
      "The mTLS API again, with the client key encrypted (PKCS#8, as OpenSSL 3 writes it) and its passphrase in an env var named by --key-pass-env.",
    smoke: true,
    load: true,
    auth: { scheme: "mtls", encryptedKey: true },
    resources: [
      {
        name: "sensor",
        collection: "sensors",
        fields: { serial: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "hmac",
    title: "HMAC-signed requests",
    tests:
      "Every request must carry base64(HMAC-SHA256(secret, timestamp + method + path + body)) with a fresh timestamp and a key id, and the spec declares no scheme: the recipe is in auth.signing in loadam.config.json. Bodies must be signed byte for byte, multipart uploads included.",
    smoke: true,
    load: true,
    auth: {
      scheme: "hmac",
      keyId: "bench-key",
      secret: "YmVuY2gtaG1hYy1zZWNyZXQ=", // ggignore: fake secret for the in-process mock API
    },
    config: {
      auth: {
        signing: {
          type: "hmac",
          secretEnv: "API_SECRET",
          keyIdEnv: "API_KEY",
          secretEncoding: "base64",
          signatureEncoding: "base64",
          stringToSign: "{timestamp}{method}{path}{body}",
          headers: {
            "X-Api-Key": "{keyId}",
            "X-Timestamp": "{timestamp}",
            "X-Signature": "{signature}",
          },
        },
      },
    },
    env: { API_KEY: "bench-key", API_SECRET: "YmVuY2gtaG1hYy1zZWNyZXQ=" }, // ggignore: fake credentials for the in-process mock API
    badEnv: { API_SECRET: "d3Jvbmc=" }, // ggignore: deliberately wrong fake secret
    resources: [
      {
        name: "payment",
        collection: "payments",
        fields: {
          currency: { type: "string", required: true },
          memo: { type: "string", required: true },
        },
      },
    ],
    extras: [signedUpload],
  },
  {
    name: "sigv4",
    title: "AWS SigV4",
    tests:
      "An API Gateway export (x-amazon-apigateway-authtype: awsSigv4, region in the server host) that checks AWS Signature Version 4 on every request, with temporary credentials (a session token), including a multipart upload. loadam must map it from the spec alone, with the standard AWS env vars.",
    smoke: true,
    load: true,
    auth: {
      scheme: "sigv4",
      region: "eu-west-1",
      accessKeyId: "AKIDBENCH", // ggignore: fake key for the in-process mock API
      secretAccessKey: "bench/sigv4+secret", // ggignore: fake secret for the in-process mock API
      sessionToken: "bench-session-token", // ggignore: fake token for the in-process mock API
    },
    env: {
      AWS_ACCESS_KEY_ID: "AKIDBENCH", // ggignore: fake key for the in-process mock API
      AWS_SECRET_ACCESS_KEY: "bench/sigv4+secret", // ggignore: fake secret for the in-process mock API
      AWS_SESSION_TOKEN: "bench-session-token", // ggignore: fake token for the in-process mock API
    },
    badEnv: { AWS_SECRET_ACCESS_KEY: "wrong" }, // ggignore: deliberately wrong fake secret
    resources: [
      {
        name: "job",
        collection: "jobs",
        fields: { queue: { type: "string", required: true } },
      },
    ],
    extras: [signedUpload],
  },
  {
    name: "session",
    title: "Session",
    tests:
      "Email + password login returns a JWT (in `data.token`) that expires after 8s; the list route is public. No config: loadam must find the login, keep tokens fresh under load, and send nothing to the public route.",
    smoke: true,
    load: true,
    auth: {
      scheme: "login",
      ttl: 8,
      users: [{ email: "ada@example.com", password: "pw-ada" }], // ggignore: fake credentials for the in-process mock API
      publicOps: ["GET /notes"],
    },
    env: { API_USER: "ada@example.com", API_PASS: "pw-ada" }, // ggignore: fake credentials for the in-process mock API
    badEnv: { API_PASS: "wrong" }, // ggignore: fake credentials for the in-process mock API
    resources: [
      {
        name: "note",
        collection: "notes",
        fields: { text: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "cookies",
    title: "Cookies",
    tests:
      "Login sets an `sid` cookie that expires after 8s, and the spec declares no security scheme at all. loadam must log in again when the session ends.",
    smoke: true,
    load: true,
    auth: {
      scheme: "login",
      cookie: true,
      ttl: 8,
      users: [{ email: "bo@example.com", password: "pw-bo" }], // ggignore: fake credentials for the in-process mock API
    },
    env: { API_USER: "bo@example.com", API_PASS: "pw-bo" }, // ggignore: fake credentials for the in-process mock API
    badEnv: { API_PASS: "wrong" }, // ggignore: fake credentials for the in-process mock API
    resources: [
      {
        name: "cart",
        collection: "carts",
        fields: { label: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "tenants",
    title: "Tenants",
    tests:
      "Ten users, each with their own login. With --users, every load VU must log in as a different user.",
    smoke: true,
    load: true,
    auth: {
      scheme: "login",
      ttl: 3600,
      users: Array.from({ length: 10 }, (_, i) => ({
        email: `user${i + 1}@example.com`,
        password: `pw-${i + 1}`, // ggignore: fake credentials for the in-process mock API
      })),
    },
    // diff and the contract suite log in as the first user; k6 VUs use the CSV.
    env: { API_USER: "user1@example.com", API_PASS: "pw-1" }, // ggignore: fake credentials for the in-process mock API
    users: `API_USER,API_PASS\n${Array.from({ length: 10 }, (_, i) => `user${i + 1}@example.com,pw-${i + 1}`).join("\n")}\n`, // ggignore: fake credentials for the in-process mock API
    resources: [
      {
        name: "project",
        collection: "projects",
        fields: { name: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "catalog",
    title: "Catalog",
    tests:
      "Read-only seeded API (no create): string ids (`sku`, `slug`) must be harvested from list responses.",
    smoke: true,
    resources: [
      {
        name: "category",
        collection: "categories",
        idField: "slug",
        idType: "slug",
        idParam: "categorySlug",
        ops: ["list", "read"],
        seed: 3,
        fields: { label: { type: "string", required: true } },
      },
      {
        name: "product",
        collection: "products",
        idField: "sku",
        idType: "slug",
        idParam: "sku",
        ops: ["list", "read"],
        seed: 5,
        fields: {
          title: { type: "string", required: true },
          categorySlug: { ref: "category", required: true },
        },
      },
    ],
  },
  {
    name: "pokedex",
    title: "Pokedex",
    tests:
      "Hypermedia lists (PokeAPI/DRF style): `{ results: [{ name, url }] }` with no id field; items accept id or name.",
    smoke: true,
    resources: [
      {
        name: "ability",
        collection: "ability",
        idParam: "id",
        idType: "int",
        listStyle: "links",
        lookupByName: true,
        ops: ["list", "read"],
        seed: 3,
        fields: { name: { type: "string", required: true } },
      },
      {
        name: "berry",
        collection: "berry",
        idParam: "id",
        idType: "int",
        listStyle: "links",
        lookupByName: true,
        ops: ["list", "read"],
        seed: 3,
        fields: { name: { type: "string", required: true } },
      },
    ],
  },
  {
    name: "petshop",
    title: "Pet shop",
    tests:
      "Petstore v3 shapes: singular `/pet`, no list route except action URL `/pet/findByStatus` with a required query param, `uri` fields, octet-stream upload, bulk array create.",
    smoke: true,
    resources: [
      {
        name: "pet",
        collection: "pet",
        ops: ["create", "read", "delete"],
        fields: {
          name: { type: "string", required: true },
          status: { type: "string", enum: ["available", "pending", "sold"], required: true },
          photoUrl: { type: "string", format: "uri", required: true },
        },
      },
    ],
    extras: [
      {
        method: "GET",
        template: "/pet/findByStatus",
        operation: ({ ref, json }) => ({
          operationId: "findPetsByStatus",
          parameters: [
            {
              name: "status",
              in: "query",
              required: true,
              schema: {
                type: "string",
                enum: ["available", "pending", "sold"],
                default: "available",
              },
            },
          ],
          responses: {
            200: { description: "OK", content: json({ type: "array", items: ref("Pet") }) },
            400: { description: "Missing status" },
          },
        }),
        handle: ({ query, items }) => {
          const status = query.get("status");
          if (!status)
            return {
              status: 400,
              body: { error: "status is required" },
              reason: "missing query param status",
            };
          return { status: 200, body: items("pet").filter((p) => p.status === status) };
        },
        example: () => ({ path: "/pet/findByStatus?status=available" }),
      },
      {
        method: "POST",
        template: "/pet/{petId}/uploadImage",
        params: { petId: "pet" },
        operation: ({ json }) => ({
          operationId: "uploadFile",
          requestBody: {
            content: {
              "application/octet-stream": { schema: { type: "string", format: "binary" } },
            },
          },
          responses: {
            200: {
              description: "OK",
              content: json({ type: "object", properties: { message: { type: "string" } } }),
            },
            415: { description: "Wrong content type" },
          },
        }),
        handle: ({ contentType, raw }) => {
          if (contentType !== "application/octet-stream")
            return {
              status: 415,
              body: { error: `got ${contentType}` },
              reason: `sent ${contentType || "no content-type"}`,
            };
          if (!raw) return { status: 400, body: { error: "empty upload" }, reason: "empty upload" };
          return { status: 200, body: { message: `${raw.length} bytes` } };
        },
        example: (ids) => ({
          method: "POST",
          path: `/pet/${ids.pet}/uploadImage`,
          body: "bytes",
          contentType: "application/octet-stream",
        }),
      },
      {
        method: "POST",
        template: "/pet/createWithList",
        operation: ({ ref, json }) => ({
          operationId: "createPetsWithList",
          requestBody: { content: json({ type: "array", items: ref("NewPet") }) },
          responses: {
            200: { description: "OK", content: json({ type: "array", items: ref("Pet") }) },
            400: { description: "Empty or invalid list" },
          },
        }),
        handle: ({ json, validate, create }) => {
          if (!Array.isArray(json) || json.length === 0)
            return { status: 400, body: { error: "no pets provided" }, reason: "empty list" };
          for (const p of json) {
            const errors = validate("pet", p);
            if (errors.length) return { status: 400, body: { errors }, reason: errors.join("; ") };
          }
          return {
            status: 200,
            body: json.map((p) =>
              create("pet", { name: p.name, status: p.status, photoUrl: p.photoUrl }),
            ),
          };
        },
        example: () => ({
          method: "POST",
          path: "/pet/createWithList",
          body: [{ name: "a", status: "sold", photoUrl: "https://example.com/a.png" }],
        }),
      },
    ],
  },
  {
    name: "drift",
    title: "Inventory (drifted)",
    tests:
      "Planted spec-vs-server drift on item endpoints plus a clean resource for false positives.",
    smoke: false,
    resources: [
      {
        name: "item",
        collection: "items",
        ops: ["list", "read"],
        seed: 3,
        fields: {
          name: { type: "string", required: true },
          price: { type: "number", required: true },
        },
      },
      {
        name: "warehouse",
        collection: "warehouses",
        ops: ["list", "read"],
        seed: 2,
        fields: { city: { type: "string", required: true } },
      },
      {
        name: "report",
        collection: "reports",
        ops: ["list"],
        seed: 1,
        fields: { title: { type: "string", required: true } },
      },
      {
        name: "supplier",
        collection: "suppliers",
        ops: ["list", "read"],
        seed: 2,
        fields: { name: { type: "string", required: true } },
      },
    ],
    // Server-side lies. Only applied to successful responses, so a tool that
    // probes with made-up ids (and gets a declared 404) will not see them.
    // Each list endpoint an item drift depends on stays clean, so the ids
    // needed to reach it are discoverable.
    mutateResponse(op, status, body) {
      if (status !== 200) return null;
      if (op === "GET /items/{itemId}")
        return { status, body: { ...body, price: String(body.price) } };
      if (op === "GET /reports") return { status, body: "id,title\n1,Q3", contentType: "text/csv" };
      if (op === "GET /warehouses/{warehouseId}") return { status: 410, body: { error: "gone" } };
      return null;
    },
    // The spec declares media-type parameters the server doesn't echo
    // (`application/json; v=1.0` vs `application/json`). Not drift.
    patchSpec(spec) {
      for (const path of ["/suppliers", "/suppliers/{supplierId}"]) {
        const ok = spec.paths[path].get.responses[200];
        ok.content = { "application/json; v=1.0": ok.content["application/json"] };
      }
      return spec;
    },
    drift: [
      { op: "GET /items/{itemId}", kind: "schema-mismatch" },
      { op: "GET /reports", kind: "content-type-mismatch" },
      { op: "GET /warehouses/{warehouseId}", kind: "undeclared-status" },
    ],
  },
];
