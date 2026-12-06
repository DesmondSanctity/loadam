# loadam accuracy benchmark

Measures how accurately loadam exercises an API, against reference APIs where
the ground truth is known.

```bash
pnpm build          # the benchmark runs the built CLI
pnpm bench          # self-test + benchmark, compared to bench/baseline.json
pnpm bench:baseline # same, then save the results as the new baseline
node bench/run.mjs --only blog,orders   # a subset (no baseline comparison)
```

Requires k6 on `PATH` for the smoke scores. Without it, only `diff` is scored.

## How it works

Each target in [`targets.mjs`](targets.mjs) is a short description of a CRUD
API. [`lib/api.mjs`](lib/api.mjs) turns it into an OpenAPI spec and a working
in-memory server. Because the benchmark owns both sides, the server records
the truth about every request loadam sends: was the path ID real, did the body
point at a real record, what status came back.

For each target the runner:

1. writes the spec and starts a fresh server,
2. runs `loadam test --mode skip`, then `k6 run smoke.js` against the server,
3. restarts the server and runs `loadam diff`,
4. scores both runs from the server's log and diff's `findings.json`.

[`selftest.mjs`](selftest.mjs) proves the benchmark is fair: a hand-written
client that reuses real IDs gets a 2xx on every operation, and every planted
drift can be reached. If the self-test fails, fix the benchmark, not loadam.

## Targets

| Target     | What it checks                                                                 |
| ---------- | ------------------------------------------------------------------------------ |
| `petstore` | Flat CRUD with integer `id`. The easy case.                                     |
| `accounts` | UUID ids in a field named `uuid`; responses wrapped in `{ data }`.              |
| `blog`     | Nested `/authors/{authorId}/posts/{postId}`; body foreign key `comment.postId`. |
| `orders`   | Create returns 201 + `Location` and no body; foreign key named `buyer`.         |
| `ledger`   | Foreign keys `from`/`to` that no name or description can reveal: needs `loadam.config.json`. |
| `vault`    | API key in a header, declared in the spec; requests without it get 401.          |
| `tokens`   | OAuth2 client credentials with a relative `tokenUrl`; tokens last 8 seconds.    |
| `password` | OAuth2 password grant, public client; tokens last 8 seconds.                    |
| `refresh`  | OAuth2 refresh tokens that rotate on use, one per user for ten users.            |
| `oidc`     | `openIdConnect` scheme set up via `auth.oauth2`; token endpoint takes only Basic client auth. |
| `mtls`     | HTTPS API that requires a client certificate.                                    |
| `mtlskey`  | The same, with a passphrase-protected PKCS#8 key.                                |
| `hmac`     | Every request HMAC-signed over timestamp, method, path and body; recipe in `loadam.config.json`. |
| `sigv4`    | API Gateway export checking AWS SigV4 on every request, with a session token.    |
| `session`  | Login returns a JWT that lasts 8 seconds; the list route is public. No config.  |
| `cookies`  | Login sets an `sid` cookie that lasts 8 seconds; the spec declares no scheme.   |
| `tenants`  | Ten accounts, passed with `--users`; each load VU must log in as its own user.  |
| `catalog`  | Read-only seeded API with string ids that must come from list responses.        |
| `drift`    | Three planted spec-vs-server mismatches plus a clean resource.                  |

## Metrics

| Metric                                   | Means                                                            | Target |
| ---------------------------------------- | ---------------------------------------------------------------- | ------ |
| Smoke: ops with a 2xx                    | Operations the smoke test actually exercised successfully        | 100%   |
| Smoke: requests using made-up path IDs   | Requests whose `{id}` didn't exist on the server                 | 0%     |
| Smoke: bodies referencing made-up IDs    | Create/update bodies pointing at records that don't exist        | 0%     |
| Smoke: requests rejected for auth (401)  | Requests that reached a gated route without working credentials | 0      |
| Load: requests rejected for auth (401)   | The same during a 20-second load test, after tokens expire       | 0      |
| Credentials sent to public routes        | Requests to `security: []` routes that carried credentials       | 0      |
| Load: VUs not given their own user       | With `--users`: VUs that logged in as someone else's account     | 0      |
| Wrong credentials not stopped up front   | Auth targets where a wrong password didn't exit 2 before load    | 0      |
| Diff: GET ops reached with real IDs      | Read endpoints `diff` actually checked                           | 100%   |
| Diff: planted drift found                | Recall on the planted mismatches                                 | 100%   |
| Diff: false-positive findings            | Findings on things that aren't actually drifted                  | 0      |

`run.mjs` exits non-zero if any headline metric is worse than the baseline,
so it can gate CI. Per-run output (specs, generated k6 rigs, k6 logs,
`results.json`) goes to `bench/.out/<timestamp>/`, which is git-ignored.

## Contract tests (`contract.mjs`)

```bash
LOADAM_BENCH_PYTHON=/path/to/venv/bin/python node bench/contract.mjs
```

Generates the Schemathesis suite with `loadam contract` and runs it with
pytest against the reference APIs. Needs a Python with `schemathesis>=4,<5`,
`pytest` and `python-dotenv`; without one it skips (exit 0).

- **Clean APIs** (`petstore`, `accounts`, `blog`, `orders`, `vault`, and the
  auth targets `tokens`, `password`, `refresh`, `oidc`, `mtls`, `session`,
  `cookies`, `hmac`, `sigv4`) behave exactly as their spec says, so every finding is a false
  positive. A test that crashes without a check code (a TLS or connection
  error) counts as an `error` finding, so a run that never authenticated can't
  pass as clean. Schemathesis doesn't treat a `401` on every call as a failure,
  so the benchmark also checks the API's own request log: every gated operation
  must get past auth at least once, or it's reported as `never-authenticated`.
  `--bad-creds` runs with each target's wrong credentials as a negative
  control: every auth target should then show findings.
- **Planted bugs**, each tied to the Schemathesis check that should report it:

  | Bug                                         | Check | API       |
  | ------------------------------------------- | ----- | --------- |
  | 500 on a valid edge input                   | ST101 | `widgets` |
  | Response body breaks its schema             | ST108 | `widgets` |
  | Undeclared status code                      | ST103 | `widgets` |
  | Endpoint ignores the declared API key       | ST401 | `widgets` |
  | DELETE says 204, record still served        | ST301 | `zombies` |
  | POST says 201, record then 404s             | ST302 | `ghosts`  |

  A stateful test stops at its first failing sequence, so each stateful bug
  has an API of its own. The stateful bugs are only reachable through the
  OpenAPI links loadam adds from its resource graph.

## Real APIs (`real.mjs`)

```bash
node bench/real.mjs            # petstore3, fakerest, pokeapi
node bench/real.mjs --strict   # exit 1 on unexpected failures
```

Smoke (1 VU × 1 iteration) and a read-only diff against public sandboxes.
Never load tests: they are shared. Failures already traced to the API (for
example petstore3's `createUser` 500s on the spec's own example) are listed
as known; anything else is reported as unexpected. Non-gating, since public
services change and go down.

## Not covered yet

- Real APIs with hand-labelled ground truth beyond pass/fail (e.g. in Docker).
- Contract scores are not in `baseline.json` yet; `contract.mjs` reports them
  on its own.
