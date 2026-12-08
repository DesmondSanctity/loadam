# Changelog

All notable changes are documented here. The format is loosely based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to semantic versioning starting from `0.1.0`.

## [Unreleased]

## [0.5.1] - 2026-12-08

### Added

- **The MCP server signs requests.** For HMAC and AWS SigV4 APIs, the generated server now writes a `sign.js` and signs every call just before it's sent, with the same env vars as the k6 rig (the SigV4 session token is optional). Before, it only wrote a note, and calls to signed APIs were rejected.

### Fixed

- **Signed multipart uploads in k6.** k6 built multipart bodies itself, so a signed rig signed them as empty and APIs that hash the body rejected them. When signing is on, loadam now writes the multipart body and boundary itself, so the signed bytes are the sent bytes. The `hmac` and `sigv4` bench targets now include a multipart upload.

## [0.5.0] - 2026-12-06

### Added

- **OAuth2 with a user.** OAuth2 schemes that need a user now work in the k6 rig, the contract suite and `loadam diff`. Before, only client credentials did, and any other flow got no auth at all.
  - **Password grant** (`flows.password`): `<SCHEME>_USERNAME` and `<SCHEME>_PASSWORD` are swapped for tokens; the client ID and secret are sent when set.
  - **Refresh tokens** (`flows.authorizationCode`, which covers PKCE and device-flow logins): sign in once, put the refresh token in `<SCHEME>_REFRESH_TOKEN`, and each VU swaps it for access tokens. Rotated refresh tokens are kept per VU, including the one the credential check rotates before load starts. `--users` can give each VU its own refresh token.
  - When a scheme lists several flows, loadam picks client credentials, then password, then refresh token.
  - `auth.oauth2` in `loadam.config.json` picks another grant, sets the token URL for `openIdConnect` schemes, and can send the client in an HTTP Basic header (`"clientAuth": "basic"`).
  - The credential check before load now covers OAuth2 token requests, so wrong OAuth2 credentials exit with code 2 too.
- **Client certificates (mTLS).** `--cert` and `--key` on `loadam test`, `loadam diff` and `loadam contract` (or `tls` in `loadam.config.json`) send a client certificate on every connection. `--key-pass-env` names the env var holding an encrypted key's passphrase (`test` and `diff`). The files are checked to hold PEM data up front and are never copied into the rig or the session archive. OpenAPI 3.1 `mutualTLS` schemes are read, and warn when no certificate is given. A failed TLS handshake stops the run before load with exit code 2 and a hint. `loadam test --insecure` skips verifying a self-signed API certificate.
- **Signed requests.** Requests can be signed after they're built, so the signature covers the exact method, URL and body sent, with a fresh timestamp. This works in the k6 rig, the contract suite (including the stateful run) and `loadam diff`.
  - **AWS SigV4:** read from API Gateway exports (`x-amazon-apigateway-authtype: awsSigv4`), with the region from the server host, and signed with `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and, when set, `AWS_SESSION_TOKEN`. Lambda function URLs sign as `lambda`.
  - **HMAC:** `auth.signing` in `loadam.config.json` describes the API's own recipe: a string to sign built from placeholders (`{method}`, `{path}`, `{body}`, `{bodySha256}`, `{timestamp}`, `{nonce}`, …), the algorithm (SHA-1, SHA-256, SHA-512), how the secret and signature are encoded, and the headers to set.
  - The k6 signer is self-contained (`k6/crypto`, no remote imports), and the k6, Node and Python signers are tested to agree; the Node signer matches AWS's published test vectors. Rigs without signing are unchanged.
  - A rejected signature (`401`, or `403` as AWS sends) stops the run before load with exit code 2 and a reminder to check the clock.
- **Benchmark:** `hmac` (an HMAC recipe from the config, no scheme in the spec, bodies signed byte for byte) and `sigv4` (an API Gateway export with temporary credentials) targets, also in the contract benchmark. The contract benchmark now also requires every gated operation to get past auth at least once (Schemathesis doesn't count `401`s on every call as failures), and `--bad-creds` runs it with wrong credentials as a negative control.
- **Benchmark:** `password` (password grant, public client), `refresh` (rotating refresh tokens, one per user for ten users) and `mtls` (an HTTPS API that requires a client certificate) targets. Each runs the short load test and must stop with exit 2 on bad credentials. The bench self-test's ideal client now logs in for the login targets, so `pnpm bench` runs again. Two more targets: `oidc` (an `openIdConnect` scheme set up through `auth.oauth2` in the config, with a token endpoint that only accepts HTTP Basic client authentication) and `mtlskey` (the `mtls` API with a passphrase-protected PKCS#8 key). The contract benchmark now runs against the `tokens`, `password`, `refresh`, `oidc`, `mtls`, `session` and `cookies` targets too, and counts tests that crash (a TLS or connection error) instead of reading them as clean. The bench CA now has the key-usage extensions that Python 3.13 requires, and the mock API answers `401` on logout without a session and `405` for other methods on its login routes.

### Changed

- **IR:** auth profiles gain `oauth2_password`, `oauth2_refresh`, `mtls`, `hmac` and `sigv4` kinds, and OAuth2 profiles an optional `clientAuth`. These are additive; the IR stays at version 1.
- The k6 rig's `.env.example` lists optional env vars (such as a password-grant client ID) as commented lines.

## [0.4.0] - 2026-12-05

### Added

- **Load testing gated endpoints.** The k6 rig now handles APIs behind a login:
  - **Login flows.** loadam finds a login operation in the spec (a public `POST` that takes a user and password and returns a token or sets a cookie). Each VU logs in once, and the login stays out of the measured results. Declare or override it with `auth.login` in `loadam.config.json`; `"login": false` turns detection off. `loadam diff` and the contract suite log in too.
  - **Token renewal.** Tokens from a login or OAuth2 are fetched again shortly before they expire. The expiry comes from `expires_in`, the JWT `exp` claim, or the cookie's `Max-Age`. A `401` triggers one retry with a new token. Renewals are counted in `loadam_auth_refreshes` and shown in the HTML report.
  - **One user per VU.** `loadam test --users users.csv` (or `auth.users` in the config) gives each VU its own row of credentials. The file is git-ignored in the rig and never archived.
  - **Credential check.** k6's `setup()` checks every login and one authenticated `GET` before sending load. If the credentials are rejected, `loadam test` exits with code 2. Skip it with `--no-preflight`.
  - `loadam test` warns when a fixed `API_TOKEN` is a JWT that expires before the run ends.
- **Benchmark:** `session` (8-second JWTs from a detected login, a public route), `cookies` (expiring session cookie, no declared scheme) and `tenants` (ten accounts) targets. `tokens` now issues 8-second tokens. Each runs a 20-second load test, and a run with wrong credentials must exit 2. New headline metrics: load-test `401`s, credentials sent to public routes, VUs without their own user, and wrong credentials not stopped.

### Changed

- **Per-operation security in the k6 rig.** Each request sends only the credentials its operation's `security` asks for. Public operations (`security: []`) get none, and schemes that share the `Authorization` header no longer overwrite each other. Specs with no `security` still send every scheme.
- **IR:** operations gain `securityRequirements` (the spec's requirement sets as written; `[]` means public), responses keep their declared headers, and auth profiles gain a `login` kind. These are additive; the IR stays at version 1.
- The k6 rig never calls logout operations, and ships a `.gitignore` for `.env` and `users.csv`.
- **Redesigned HTML report.** It now opens with the verdict and, when a run failed, why: each broken threshold with its measured value and limit, and the endpoints that failed. Below that are the key numbers (each with its threshold), the latency percentiles against the p95 limit (log scale when they span a wide range), and an endpoints table (ten per page) you can filter, search and sort, with each endpoint's pass rate, p95 and status codes, and its checks and response codes one click away. The slowest endpoint is marked. With `--mode both`, a switch flips every number between the smoke and load runs. Drift findings and failed contract tests are listed one per card. The report follows the site's look, works on a phone, has a light/dark switch, and still works offline as one file.
- **Overall status is stricter.** A broken threshold or a single failed endpoint now marks the run failed (before, a mostly passing run read as "partial"). Endpoints that weren't called show "not run" and don't count.

### Fixed

- **Sessions recorded every k6 threshold as failed.** The CLI read k6's `--summary-export` file as if it were the other summary format, so `meta.json`, `loadam show` and `--json` output listed passing thresholds as failed and had no metrics. The report now trusts the k6 summary over those strings, so older sessions render correctly too.
- **HTML report showed no k6 numbers for runs started by `loadam test`.** k6's `--summary-export` writes metrics in a flat format the report didn't read, so p95, request counts and error rates were missing. Both formats are read now.

## [0.3.0] - 2026-12-05

### Added

- **`loadam contract --run`** (with `--python` / `LOADAM_PYTHON`) runs the generated suite with pytest and archives `contract-junit.xml` and the failures. `loadam show` lists failing tests and `loadam report` renders them with a "passed/total tests" status.
- **Stateful contract tests.** loadam adds OpenAPI links inferred from the resource graph (create/list → item ops, and between ops on the same item), so Schemathesis chains create → read → update → delete with real IDs and catches use-after-delete (`ST301`) and lost creates (`ST302`).
- **`loadam.config.json`** (`--config` on `init`, `test`, `contract`, `mcp`, `diff`) corrects inferred ID fields, body references, and path parameters. Unknown names fail with the list of known ones.
- **Body references from field descriptions**: a `buyer` field described as "The customer placing the order" now points at `Customer`. Also honours `x-loadam-ref`.
- **Accuracy benchmark** in `bench/`: `pnpm bench` (smoke + drift vs a saved baseline), `pnpm bench:contract` (planted bugs vs false alarms), `pnpm bench:real` (public APIs, gentle traffic only).
- **OAuth2 client credentials** in the contract suite and `loadam diff` (token fetched from the spec's `tokenUrl`).

### Security

- **Dependency upgrades clear every `pnpm audit` advisory** (47 before, 0 after), including GHSA-26w7-cxv4-gfx2 in Astro (website only).
  - Shipped with the CLI: `@faker-js/faker` 9 → 10 (code execution via `helpers.fake`), `zod` 3 → 4 (memory exhaustion while validating), and patched `js-yaml` and `fast-uri` in the lockfile. Their parent packages' ranges already allow the fixed versions.
  - Development only: `vitest` 2 → 4, `tsup` 8 → 9 (esbuild 0.28), and same-major `pnpm.overrides` floors for `js-yaml`, `fast-uri`, `nanoid`, `postcss`, `source-map-js` and `cross-spawn`.

### Breaking

- **Node.js 20.19+ (or 22.13+)** is now required, because Faker 10 needs it. Declared in `engines`.
- **Generated contract suites need Schemathesis 4** (`schemathesis>=4,<5`). Regenerate existing suites with `loadam contract`; suites generated by 0.2.x target Schemathesis 3.

### Changed

- **Contract suite rewritten for Schemathesis 4** (`schemathesis>=4,<5`). The old suite targeted Schemathesis 3 and failed on startup with 4. Credentials now come from an auth provider in `loadam_hooks.py`; every check runs, derandomized. "Valid data rejected" is turned off only for operations whose bodies reference other resources.
- **k6 rig reuses real IDs**: from create responses (including `Location` headers and `{ data }` envelopes), list responses, and hypermedia links; body references are filled with records the run created.
- **`loadam diff`** reads credentials from the spec's security schemes and discovers IDs from list responses.
- **Website** moved to Astro 7.4 / Starlight 0.43 (fixes GHSA-26w7-cxv4-gfx2) and needs Node 22.23.4+ to build. The CLI still supports Node 20.

### Fixed

- Generated `flow.js` lost the backslashes in its numeric-ID regex (`/^-?d+(.d+)?$/`), so numeric IDs read from URLs were never coerced to numbers.
- Type error in `compareVersions` under `noUncheckedIndexedAccess`; `pnpm typecheck` passes again.
- `pnpm lint` passes on the whole repo (ignores `website/.astro`, no `useConst` false positives in Svelte/Astro).

### Results

Benchmark before → after: smoke operations with a 2xx 91.8% → 100%; requests with made-up path IDs 10% → 0%; bodies pointing at made-up records 33.3% → 0%; contract planted bugs found 0/6 → 6/6 with 0 false alarms.

## [0.2.4] - 2026-05-02

### Added

- **HTML report — brand row** with a gauge-needle SVG mark and `loadam` wordmark linking to the GitHub repo. Amber→red gradient (`#f59e0b→#ef4444`) used consistently for the mark, the wordmark accent, and the CLI ASCII banner.
- **Per-endpoint sidebar** in the HTML report — every operation in the spec gets its own status pill with `data-state` (`ok`/`warn`/`bad`/`muted`), live p95 from k6, and HTTP status-code distribution segmented as 1xx/2xx/3xx/4xx/5xx bars.
- **Filter chips** — All / Failed / Flaky / Passed radios above the sidebar. Pure CSS (`:checked ~ sibling`), zero JS.
- **Three-tier overall status** in the header chip: `passed` (≥ 99% pass rate) · `flaky` / `partial` (≥ 95%) · `failed` (< 95%). Replaces the previous binary pass/fail framing. Failure panel heading switches from "Why this failed" (red) to "Issues to investigate" (amber) for the warn tier.
- **Per-op latency Trend & status Counter** emitted by generated k6 scripts (`loadam_op_latency`, `loadam_op_status`) tagged with `name` and `bucket`. Sentinel thresholds force k6 to surface the sub-metrics in `--summary-export` so the report can render per-op p95 and status distribution without re-parsing logs.
- **Collapsible threshold lists** — the failure panel and sidebar now show the first few entries inline with a `+N more` `<details>` toggle. Keeps the page readable when many thresholds fail.
- **`Generating k6 scripts for N operations…` status line** — fills the previously silent gap between spec parse and k6 launch on large specs.

### Fixed

- **Threshold-noise leak** — generated sentinel sub-metrics (`loadam_op_latency`, `loadam_op_status`) were being counted as failed thresholds in `meta.json`, surfacing as e.g. "330 thresholds failed" on a healthy run. `digestK6Summary()` now skips them at the source; the renderer also defensively filters them.
- **Filter-chip radio dots leaking into the layout** when the radios were direct children of `.ep-layout`. CSS selector hardened to `.ep-layout > .ep-filter-radio`.
- **Sidebar height** bumped from 520px to 820px so larger specs (~27 ops) don't get prematurely scroll-trapped.

### Changed

- **GitHub repo URL** corrected to `https://github.com/DesmondSanctity/loadam` (footer + brand link).
- **CLI banner** color switched from cyan to amber (`38;5;208`) to match the brand mark.

### Internal

- `packages/report` exports `OverallStatus` + `computeOverall()`; `OpMetrics`/`OpRunMetric` interfaces; `collectOpMetrics()` parses tagged k6 sub-metrics; `isSentinelThreshold()` strips `<run>:` prefixes before matching.
- `packages/test-k6` `emitSmokeJs(ctx)` / `emitLoadJs(ctx)` now take the compiler ctx and embed `emitOpThresholds(ctx)` output.
- 14 report tests + 8 test-k6 + 34 cli passing.

## [0.2.3] - 2026-05-01

### Added

- **`LOADAM_TARGET` environment variable** — drop the `--target` flag from every invocation by exporting it once per shell. CLI flag still wins when both are set; precedence is `--target` > `LOADAM_TARGET` > none. Wired into `loadam test`, `loadam contract`, `loadam mcp`, and `loadam diff`.
- **Inline k6 summary in `loadam show`** — when invoked on a `test` session, `loadam show` now prints headline metrics (`http_req_duration` p95, request count, throughput, error rate) and threshold pass/fail counts pulled directly from the archived `k6-*-summary.json` artefact. Mirrors the existing inline drift-report behaviour for `diff` sessions.
- **Demo HTML report** — committed under [examples/demo/](examples/demo/), generated by running `loadam test` against the live Swagger Petstore. Showcases the v0.2.2 report rendering on a real session.
- **README v0.2 refresh** — quickstart, commands table, and project layout now reflect interactive auth, the session archive, and HTML reports. Added a "Session archive & HTML reports" section.

### Internal

- New helper `packages/cli/src/util/target.ts` (`resolveTarget()`) centralises env-var fallback for `--target`. 4 unit tests cover precedence and edge cases.
- `loadam diff` `--target` is no longer `requiredOption`; it is validated explicitly after env-var resolution to give a single clean error message.
- Release workflow now (1) runs a CLI smoke against the built artefact (init + mcp on the petstore fixture), (2) verifies the `npm pack` tarball contains `dist/bin.js`, `dist/index.js`, `package.json`, `README.md`, and `LICENSE`, and (3) requires a CHANGELOG entry for the version being published before the OIDC publish step runs.
- `internal/08-v03-design.md` — design draft for v0.3 (baseline pinning + p95/error-rate regression gate).

## [0.2.2] - 2026-05-01

### Added

- **HTML reports** — new `loadam report [id|prefix|latest] [--open] [-o path]` command. Renders a single-file, fully self-contained HTML report (~7 KB minimum, scales with run size) for any archived session. No external resources, no fetch calls, no fonts pulled at runtime — safe to attach as a CI artifact, drop in Slack, or scp around.
- Sections rendered: header (title, target, command, duration, pass/fail badge), summary cards (p95, request count, error rate, threshold counts), thresholds, latency tables + percentile bars per k6 run (smoke / load), drift markdown verbatim (when session is from `loadam diff`), contract failures, run details (flags, env vars, spec sha256, IR digest), footer.
- Auto dark/light mode via `prefers-color-scheme`; tabular-numeric layout for percentile readability.
- Inlined JSON data payload (`<script type="application/json" id="loadam-data">`) so downstream tooling can extract structured data from the artifact.
- `--open` flag opens the rendered report in the default browser via `open` (macOS), `xdg-open` (linux), or `start` (windows). Best-effort; silently no-ops if the platform opener isn't available.

### Internal

- New workspace package `@loadam/report` exposing `renderReport({meta, k6Summaries, driftMarkdown, contractFailures, loadamVersion})`. Pure function; no I/O. Bundled into the single `loadam` binary via tsup `noExternal`.
- HTML escaping is applied to every user-controlled field (spec title, target URL, flag values, drift markdown, contract test names). The inlined JSON payload escapes `</script>` sequences so a malicious flag value can't break out of its tag.
- 10 new tests covering: passing/failing status, k6 metric surfacing, drift inclusion, contract failures, XSS guards on HTML and JSON payloads, no-external-URLs invariant, missing-optional-fields handling.

## [0.2.1] - 2026-05-01

### Added

- **Session archive** — every `loadam test`, `contract`, and `diff` run now writes a timestamped session directory under `loadam-out/sessions/<id>/` containing `meta.json`, `ir.json`, the relevant artefacts (k6 summaries, `drift.md`, `findings.json`), and pass/fail thresholds. Session dirs are append-only and content-addressed (spec sha256 + IR digest).
- New `loadam history [--limit N] [--command test|contract|diff] [--json]` — list past sessions newest-first.
- New `loadam show <id|prefix|latest> [--json]` — inspect a session: command, target, spec digest, thresholds, summary metrics, artefacts on disk. For `diff` sessions, prints the archived `drift.md` inline.
- New `loadam clean [--keep N] [--older-than 30d] [--yes]` — delete old sessions. Defaults to dry-run; pass `--yes` to apply. Supports duration suffixes `s`/`m`/`h`/`d`.
- Auto-generated `loadam-out/sessions/.gitignore` so users don't accidentally commit session archives (which can include redacted-but-not-cryptographically-scrubbed flag dumps).
- `k6` runs now write `--summary-export=` JSON files into the session dir; `loadam show` surfaces p95 / req count from these summaries.
- All command JSON outputs now include a `sessionId` field for downstream tooling.

### Internal

- New `packages/cli/src/session/` module: `createSession()`, `listSessions()`, `resolveSessionId()` (supports git-style unambiguous prefix matching + `latest` alias), `cleanSessions()`. Schema versioned (`schemaVersion: 1`). Flags written to `meta.json` are sanitized — values matching `/(token|secret|password|pass|key|credential|auth)/i` are replaced with `[redacted]` regardless of provenance.
- 11 new tests covering session create/finalize roundtrip, listing newest-first, prefix resolution + ambiguity errors, dry-run vs apply clean, age-based clean, and secret-flag redaction.

## [0.2.0] - 2026-05-01

### Added

- **Interactive auth & run** — `loadam test` now detects required env vars from the spec's security schemes and prompts the user with masked password input, writes a real `.env` (mode 0600) instead of just `.env.example`, then offers to run smoke / load / both immediately.
- New `--mode <smoke|load|both|skip>` flag — selects what to run after generating the rig. Aliased shorthands considered for later (`--smoke` / `--load`).
- New `--no-interactive` flag — disables all prompts; CI mode also auto-detected via `CI` env var and non-TTY stdin.
- New `loadam test` JSON report fields: `envVars`, `envAction` (`wrote` / `skipped` / `not-needed`), `interactive`, `run` (with `mode`, `smokeExit`, `loadExit`).
- `k6` binary detection on PATH — friendly error with install link if missing instead of cryptic spawn failure.

### Changed

- `compileK6()` result now exposes `auth` and `baseUrl` so consumers can inspect required env vars without re-walking the IR.
- `.env` file written on interactive runs preserves existing keys by default; reports which keys were written vs preserved.
- Honours env vars already set in the parent shell — no prompt for vars that are already in scope.

## [0.1.2] - 2026-05-01

### Fixed

- `loadam --version` now reports the actual package version instead of a hardcoded `0.0.0`. Version is injected at build time from [packages/cli/package.json](packages/cli/package.json) via tsup `define`.

## [0.1.1] - 2026-05-01

### Changed

- Package metadata: added `keywords`, `homepage`, `repository`, `bugs`, `license` fields so the npm page shows GitHub link, issue tracker, and Apache-2.0 badge.
- README demo image switched to absolute `raw.githubusercontent.com` URL so it renders on the npm page (not just on GitHub).

### Released via

- First release published through the automated GitHub Actions workflow with npm Trusted Publishing (OIDC) — verifies the end-to-end release pipeline.

## [0.1.0] - 2026-05-01

### Added

- **`@loadam/core`** — IR Zod schemas (`IR_VERSION = '1'`) and OpenAPI 3.x adapter (`fromOpenApi`, `fromOpenApiFile`).
- **`@loadam/graph`** — heuristic resource-graph inference (Pet → Order → User), `renderGraphTree` for the CLI tree view.
- **`@loadam/data`** — stateful faker over `json-schema-faker` with deterministic seed and registry overlay.
- **`@loadam/auth`** — auth profile types + `importCurl` tokenizer (bearer / apiKey / basic).
- **`@loadam/test-k6`** — IR → 8-file k6 rig (`smoke.js`, `load.js`, `flow.js`, `config.js`, `fixtures.json`, `package.json`, `.env.example`, `README.md`); stateful ID threading via per-iteration `state` map.
- **`@loadam/test-contract`** — IR → Schemathesis pytest project (pyproject + conftest + property-based tests + embedded spec).
- **`@loadam/test-drift`** — live API probe + Markdown diff report; severity-aware (`error` / `warning` / `info`); shared `countBySeverity` helper.
- **`@loadam/mcp`** — IR → runnable MCP server emitter (8-file ESM JS project): `bin.js` (stdio + Streamable HTTP), `server.js` (low-level `Server` API w/ `ListTools` + `CallTool`), `tools.js`, `client.js`, `auth.js`. Pinned to `@modelcontextprotocol/sdk@^1.29.0`. Read-only by default; `--writes` opts in mutating ops.
- **`loadam`** — commands: `init`, `test`, `contract`, `mcp`, `diff`, `auth import`, `completion`, `update`. Every command supports `--json` for CI use. Friendly errors for `ZodError`, `ENOENT`, parse errors. ASCII banner on `--help` and bare invocation.

### Tooling & Distribution

- GitHub Actions CI matrix (Ubuntu/macOS × Node 20/22): lint + build + test.
- Single-package distribution: `tsup` bundles all `@loadam/*` workspace deps into `packages/cli` so `npm i -g loadam` (or `npx`) installs without exposing internal scopes.
- Husky pre-commit (lint-staged) + pre-push (full lint + build + test) hooks.
- `loadam update` self-check against the npm registry (3s timeout, no telemetry).
- Bash / zsh / fish shell completions via `loadam completion <shell>`.
- No-telemetry stance documented in [SECURITY.md](SECURITY.md) and README.
- Animated demo at [.github/assets/demo.svg](.github/assets/demo.svg), regenerable with `pnpm demo` (deterministic asciicast synthesized from real CLI output).
- Automated release workflow ([.github/workflows/release.yml](.github/workflows/release.yml)): on push to `main`, compares `loadam` version to npm and — if changed — publishes with provenance, tags `vX.Y.Z`, and creates a GitHub Release.

### Verified

- Petstore: end-to-end run for k6 (smoke 4/4 ops 2xx, p95 ≈ 12 ms vs Prism), MCP (Claude Desktop + custom MCP client driver list & call tools), drift (deliberately-stale fixture produces 2 errors with precise instance paths).
- Multi-spec smoke: `test` + `mcp` + `contract` complete cleanly on `httpbin-mini` (no auth) and `bookstore` (bearer + multi-server) without code changes.
- 101 tests passing across 9 packages.
