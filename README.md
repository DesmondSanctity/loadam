# loadam

[![CI](https://github.com/DesmondSanctity/loadam/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/DesmondSanctity/loadam/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/loadam)](https://www.npmjs.com/package/loadam)
[![npm downloads](https://img.shields.io/npm/dm/loadam)](https://www.npmjs.com/package/loadam)
[![Node](https://img.shields.io/badge/node-%E2%89%A520.19-339933)](#install)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

> Point loadam at an OpenAPI spec. Get back a working **k6 load test**, a **Schemathesis contract suite**, a **drift check** against your live API, and an **MCP server** for agents. OSS, Apache 2.0.
>
> **Website and docs:** [loadam.pages.dev](https://loadam.pages.dev)

<p align="center">
 <img src="https://raw.githubusercontent.com/DesmondSanctity/loadam/main/.github/assets/demo.svg" alt="loadam in 30 seconds" width="720">
</p>

```bash
npm i -g loadam          # or: npx loadam ...
loadam test ./openapi.yaml --target https://api.example.com
# Interactive: prompts for missing creds, runs k6 smoke, archives the session.
loadam report --open     # Single-file HTML report with charts.
```

That's it. One spec → a load test, a contract suite, a drift check, and an MCP server, **plus** a session archive and an HTML report. **One engine, two surfaces:**

- **Test surface** — adversarial. Break the API: load, perf, contract drift.
- **Agent surface** — cooperative. Let LLM agents use the API safely via MCP (stdio + HTTP).

Both are compiled from the same **Intermediate Representation (IR)** built from your spec.

> **What's new in 0.5.1**: signed requests now work everywhere. The generated MCP server signs HMAC and AWS SigV4 calls, and k6 load tests sign multipart uploads byte for byte. 0.5.0 added the rest: OAuth2 logins that need a user (the password grant, and refresh tokens for browser logins such as PKCE), client certificates for mutual TLS, and signed requests: AWS SigV4, read straight from API Gateway exports, or an HMAC recipe of the API's own. Wrong credentials, a rejected certificate or a rejected signature stop the run with exit code 2 before any load. See the [CHANGELOG](CHANGELOG.md#051---2026-12-08) for the full list.

---

## Install

```bash
# Global install — gives you the `loadam` binary on $PATH:
npm i -g loadam

# Or run on demand without installing:
npx loadam <command>

# Or pin per-project:
npm i -D loadam && npx loadam <command>
```

Once installed globally, all examples below work as `loadam <command>` (no `npx` prefix).
Requires Node.js 20.19+ (or 22.13+). The generated rigs have their own runtime requirements: **k6** for load tests, **Python 3.10+** for contract tests, **Node.js 20+** for the MCP server.

## 30-second quickstart

```bash
# 1. Inspect what loadam sees in your spec.
loadam init ./openapi.yaml

# 2. Generate + run a k6 smoke test in one shot (interactive: prompts for creds).
loadam test ./openapi.yaml --target https://api.example.com

# 3. Browse archived runs and open the HTML report.
loadam history
loadam show latest
loadam report latest --open

# 4. Generate and run a Schemathesis contract suite (sends writes: use staging).
pip install "schemathesis>=4,<5" pytest python-dotenv
loadam contract ./openapi.yaml --target https://staging.example.com --run

# 5. Generate an MCP server. Read-only by default.
loadam mcp ./openapi.yaml
cd loadam-out/mcp && npm install && node bin.js          # stdio (Claude Desktop)
node bin.js --http                                       # streamable HTTP

# 6. Detect drift between spec and live API.
loadam diff ./openapi.yaml --target https://api.example.com -o drift.md
```

Every command supports `--json` for CI, and `--no-interactive` to skip prompts:

```bash
loadam test ./openapi.yaml --target $LOADAM_TARGET --no-interactive --json | jq .sessionId
```

Set `LOADAM_TARGET` once per shell to drop the `--target` flag from every invocation.

<p align="center">
 <img src="https://raw.githubusercontent.com/DesmondSanctity/loadam/main/.github/assets/report-screenshot.png" alt="loadam HTML report" width="720">
 <br>
 <sub><i>The single-file HTML report: the verdict and why, key numbers against their thresholds, latency percentiles, then every endpoint.</i></sub>
</p>

## Commands

| Command                       | What it does                                                          | Output                            |
| ----------------------------- | --------------------------------------------------------------------- | --------------------------------- |
| `loadam init <spec>`          | Parse spec → IR with inferred resource graph                          | `loadam.ir.json`                  |
| `loadam test <spec>`          | Compile + (optionally) run k6 smoke / load; archives the session      | `loadam-out/k6/` + session        |
| `loadam contract <spec>`      | Compile to a Schemathesis pytest project; `--run` runs it             | `loadam-out/contract/` + session  |
| `loadam mcp <spec>`           | Compile to a runnable MCP server (stdio + HTTP)                       | `loadam-out/mcp/`                 |
| `loadam diff <spec>`          | Probe a live API and report spec-vs-reality drift                     | Markdown + session                |
| `loadam history`              | List archived sessions (newest first)                                 | table or `--json`                 |
| `loadam show <id\|latest>`    | Show a session's metadata + inline k6/drift/contract summary          | text or `--json`                  |
| `loadam report <id\|latest>`  | Render a single-file HTML report (charts, threshold table)            | `report.html` (`--open` to view)  |
| `loadam clean`                | Prune session archive (`--older-than 7d`; dry run unless `--yes`)     | text or `--json`                  |
| `loadam auth import`          | Infer an auth profile from a `curl` command                           | JSON / pretty                     |
| `loadam update`               | Check npm for a newer version of `loadam`                             | text or `--json`                  |
| `loadam completion`           | Print bash/zsh/fish completion script                                 | stdout                            |

Use `--no-interactive` on `test` to skip prompts (CI-safe), and set `LOADAM_TARGET` to avoid repeating `--target`.

## What you get from `loadam mcp`

- A self-contained npm project (8 files, ESM JS, no build step required).
- One MCP tool per safe HTTP operation. **Read-only by default;** opt in with `--writes`.
- stdio transport (Claude Desktop, Cursor) and Streamable HTTP transport on the same binary.
- Auth read from environment variables — secrets are **never** inlined into generated code.
- Path-param substitution, JSON body marshalling, response framing as MCP tool content.

```jsonc
// Drop into ~/Library/Application Support/Claude/claude_desktop_config.json:
{
 "mcpServers": {
  "petstore": {
   "command": "node",
   "args": ["/abs/path/to/loadam-out/mcp/bin.js"],
   "env": { "BASE_URL": "https://petstore.swagger.io/v1", "X_API_KEY": "..." },
  },
 },
}
```

## Session archive & HTML reports

Every `loadam test`, `loadam contract`, and `loadam diff` invocation is archived to `./loadam-out/sessions/<id>/` with the parsed IR, the exact spec source, command flags, exit code, and any artefacts the run produced (k6 summary JSON, drift markdown, contract findings). The archive is local-only — it never leaves disk.

```bash
loadam history                       # newest 20 sessions
loadam show latest                   # inline k6 p95 / threshold pass-fail
loadam report latest --open          # one-file HTML report (charts, dark mode)
loadam clean --older-than 7d --yes   # prune old runs (dry run without --yes)
```

The HTML report is a single self-contained file (no external CDNs, no JS dependencies) and is safe to drop into a CI artefact store, gh-pages, or Slack. It opens with the verdict and the reason a run failed (the threshold that broke, with the measured value, and the endpoints that failed), then the key numbers, latency percentiles against your p95 limit, and a table of every endpoint you can filter, search and sort, with its pass rate, p95 and status codes. It works on a phone, in light or dark.

## How accurate is it?

Measured, not assumed. The [`bench/`](bench/) suite runs loadam against reference APIs whose ground truth is known, and exits non-zero if any number gets worse than the saved baseline:

| Metric | Result |
| --- | --- |
| Smoke test: operations that get a 2xx | 100% |
| Requests using a made-up path ID / body reference | 0% / 0% |
| Drift check: planted mismatches found, false findings | 100%, 0 |
| Contract tests: planted bugs found, false alarms on correct APIs | 6/6, 0 |
| Load test on APIs with 8-second tokens: requests rejected for auth | 0 |
| Real APIs (PokeAPI, FakeRESTApi, Petstore v3): failures caused by loadam | 0 (PokeAPI 102/102) |

```bash
pnpm build && pnpm bench   # also: pnpm bench:contract, pnpm bench:real
```

When loadam can't tell from the spec which resource a field points at (say `Transfer.from` → `Account`), tell it once in `loadam.config.json`; every command picks it up:

```json
{ "refs": { "Transfer.from": "Account" }, "resources": { "Product": { "idField": "sku" } } }
```

See [bench/README.md](bench/README.md) for how each metric is scored.

## Gated endpoints

APIs behind a login work without extra setup. loadam finds the login operation in the spec, and each virtual user logs in and fetches a new token before the old one expires. Public operations get no credentials, and a wrong password stops the run before any load is sent (exit code 2).

```bash
export API_USER=me@example.com API_PASS=…
loadam test ./openapi.yaml --mode load                     # logs in, renews tokens
loadam test ./openapi.yaml --mode load --users users.csv  # one account per VU
```

If loadam can't tell which operation logs in, declare it in `loadam.config.json`:

```json
{ "auth": { "login": { "operation": "POST /auth/login", "body": { "email": "${API_USER}", "password": "${API_PASS}" }, "token": "data.token" } } }
```

See the [gated endpoints guide](https://github.com/DesmondSanctity/loadam/blob/main/website/src/content/docs/docs/guides/gated-endpoints.mdx) for cookie sessions, token expiry and user pools.

## Why loadam

Most teams have an OpenAPI spec sitting in a repo and **none** of the rigs that should fall out of it. They wire each one by hand, badly, and then drift. Loadam treats the spec as the source of truth and emits everything once: load, contract, drift, agent. One shape of input, four shapes of output, zero hand-rolled boilerplate.

## Privacy & telemetry

**Zero telemetry.** No analytics, no crash reporting, no phone-home. The CLI only talks to the API you point it at (`loadam diff`, and the k6 or contract runs it starts for you), plus the npm registry when you run `loadam update`. Generated rigs talk only to whatever target you configure. See [SECURITY.md](SECURITY.md) for the full guarantee.

## Shell completion

```bash
loadam completion bash > ~/.loadam-completion.bash && echo 'source ~/.loadam-completion.bash' >> ~/.bashrc
loadam completion zsh  > "${fpath[1]}/_loadam"          # then restart shell
loadam completion fish > ~/.config/fish/completions/loadam.fish
```

## Project layout

```
packages/
  core/          IR (Zod schemas) + OpenAPI adapter
  graph/         Resource graph inference (Pet → Order → User)
  data/          Stateful faker (json-schema-faker + registry overlay)
  auth/          Profile types + curl tokenizer
  test-k6/       k6 compiler — emits smoke.js + load.js + fixtures
  test-contract/ Schemathesis compiler — emits pytest project
  test-drift/    Live probe + Markdown diff report
  mcp/           MCP compiler — emits stdio + HTTP server
  report/        Pure-function HTML report renderer (no DOM dependency)
  cli/           commander-based CLI tying it all together
```

## Status

loadam handles CRUD-style specs end-to-end, including nested resources, wrapped responses, and specs with 100+ operations (PokeAPI's 102 pass the smoke test). Heavy polymorphism (`oneOf`, discriminators) may still need hand edits to the generated files.

|                           | Now (0.5)             | Planned                      |
| ------------------------- | --------------------- | ---------------------------- |
| OpenAPI 3.x               | ✅                    |                              |
| Postman / HAR / curl      | curl only             | Postman + HAR                |
| k6 smoke + load           | ✅                    |                              |
| Schemathesis contract     | ✅                    |                              |
| Drift report              | ✅                    |                              |
| MCP server (stdio + HTTP) | ✅ read-only default  | per-op `--writes` opt-in     |
| Auth                      | bearer, apiKey, basic, OAuth2 client credentials, password and refresh token¹, login flows², client certificates (mTLS), HMAC request signing and AWS SigV4³ | AWS credentials from `~/.aws` profiles |
| Spec scale                | 100+ ops              | ~600 ops + polymorphism      |

¹ k6 test, contract suite, and `diff`. The generated MCP server leaves OAuth2 for you to wire up. For browser logins (PKCE, device flow), sign in once and give loadam the refresh token.
² A login operation in the spec (or in `loadam.config.json`) that returns a token or a session cookie.
³ k6 test, contract suite, `diff`, and the generated MCP server. SigV4 is read from API Gateway exports; HMAC recipes are set in `loadam.config.json`.

## Examples

- [examples/basic-openapi](examples/basic-openapi/) — petstore, no auth required to generate
- [examples/with-auth](examples/with-auth/) — bookstore with bearer auth + multi-server

## Development

```bash
pnpm install
pnpm -r build
pnpm -r test
pnpm lint && pnpm typecheck
pnpm bench          # accuracy benchmark (needs k6)
```

Conventions:

- TypeScript strict + ESM; Node 20.19+ (the website needs Node 22.23.4+); pnpm 9.15+.
- Biome for formatting and linting (2-space indent, double quotes). Run `pnpm fix`.
- Vitest for tests. Every package ships with goldens against the petstore fixture.

## Documentation

- [CHANGELOG](CHANGELOG.md)
- [CONTRIBUTING](CONTRIBUTING.md)
- [SECURITY](SECURITY.md)

## License

Apache 2.0. Permissive on purpose — the value is the IR + scenario synthesis, not the runner.
