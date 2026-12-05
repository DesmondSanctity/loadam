import { describe, expect, it } from "vitest";
import type { K6Summary, SessionMeta } from "../src/index.js";
import { normalizeSummary, renderReport } from "../src/index.js";

const BASE_META: SessionMeta = {
  schemaVersion: 1,
  id: "2026-05-01T11-32-45-smoke-pet-store",
  command: "test",
  flags: { mode: "smoke", target: "https://api.example.com" },
  spec: {
    path: "/tmp/petstore.yaml",
    sha256: "abc123def456abc123def456abc123def456abc123def456abc123def456abc1",
    title: "Pet Store",
    version: "1.0.0",
  },
  irDigest: "deadbeefdeadbeefdeadbeefdeadbeef",
  target: "https://api.example.com",
  envVars: ["API_TOKEN"],
  startedAt: "2026-05-01T11:32:45.000Z",
  endedAt: "2026-05-01T11:32:50.000Z",
  durationMs: 5000,
  exitCode: 0,
  thresholds: {
    passed: ["http_req_duration: p(95)<500"],
    failed: [],
  },
  summary: { p95: 142, reqs: 100 },
  artefacts: ["meta.json", "ir.json", "k6-smoke-summary.json"],
};

describe("renderReport", () => {
  it("renders a complete passing report", () => {
    const html = renderReport({ meta: BASE_META, loadamVersion: "0.2.2" });
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<title>Pet Store · test · 2026-05-01T11-32-45-smoke-pet-store</title>");
    expect(html).toContain('class="status status-ok">Passed<');
    expect(html).toContain("Pet Store");
    expect(html).toContain("https://api.example.com");
    expect(html).toContain("API_TOKEN");
    expect(html).toContain("loadam 0.2.2");
    // Inlined data payload
    expect(html).toContain('id="loadam-data"');
  });

  it("renders FAILED badge when exit code non-zero", () => {
    const html = renderReport({
      meta: {
        ...BASE_META,
        exitCode: 1,
        thresholds: { passed: [], failed: ["http_req_duration"] },
      },
      loadamVersion: "0.2.2",
    });
    expect(html).toContain('class="status status-bad">Failed<');
    expect(html).toContain("Why it failed");
    expect(html).toContain("http_req_duration");
  });

  it("renders FAILED when thresholds failed even if exit code 0", () => {
    const html = renderReport({
      meta: { ...BASE_META, exitCode: 0, thresholds: { passed: [], failed: ["http_reqs.rate"] } },
      loadamVersion: "0.2.2",
    });
    expect(html).toContain('class="status status-bad">Failed<');
  });

  it("surfaces k6 metrics into latency section + summary cards", () => {
    const k6: K6Summary = {
      metrics: {
        http_req_duration: {
          type: "trend",
          values: {
            min: 12,
            med: 45,
            avg: 60,
            "p(90)": 100,
            "p(95)": 142,
            "p(99)": 280,
            max: 500,
          },
        },
        http_reqs: { values: { count: 1234, rate: 12.5 } },
        http_req_failed: { values: { rate: 0.012 } },
      },
    };
    const html = renderReport({
      meta: BASE_META,
      k6Summaries: { smoke: k6 },
      loadamVersion: "0.2.2",
    });
    expect(html).toContain(">Latency<");
    expect(html).toContain("142 ms"); // p(95)
    expect(html).toContain("500 ms"); // max
    expect(html).toContain(">p95 latency<");
    expect(html).toContain("1,234");
    expect(html).toContain("12.5/s");
    expect(html).toContain("1.20%"); // failure rate
  });

  it("shows token renewals and auth rejections when the rig authenticates", () => {
    const k6: K6Summary = {
      metrics: {
        http_reqs: { values: { count: 10, rate: 1 } },
        loadam_auth_refreshes: { type: "counter", values: { count: 7 } },
        loadam_auth_rejected: { type: "counter", values: { count: 2 } },
      },
    };
    const html = renderReport({
      meta: BASE_META,
      k6Summaries: { load: k6 },
      loadamVersion: "0.3.0",
    });
    expect(html).toContain(">Token renewals<");
    expect(html).toContain(">Auth rejected<");
  });

  it("reads k6 --summary-export files, which the CLI archives", () => {
    const exported = {
      metrics: {
        http_req_duration: { avg: 1, "p(95)": 142, thresholds: { "p(95)<1000": false } },
        http_reqs: { count: 1234, rate: 12.5 },
        http_req_failed: { passes: 3, fails: 997, value: 0.003, thresholds: { "rate<0.05": true } },
      },
    } as unknown as K6Summary;
    const n = normalizeSummary(exported);
    expect(n.metrics?.http_req_failed?.values?.rate).toBe(0.003);
    expect(n.metrics?.http_req_failed?.thresholds?.["rate<0.05"]).toEqual({ ok: false });
    expect(n.metrics?.http_req_duration?.thresholds?.["p(95)<1000"]).toEqual({ ok: true });
    const html = renderReport({
      meta: BASE_META,
      k6Summaries: { smoke: exported },
      loadamVersion: "0.3.0",
    });
    expect(html).toContain("142 ms");
    expect(html).toContain("12.5/s");
    expect(html).toContain("0.30%");
  });

  it("keeps unrecognised drift markdown readable", () => {
    const html = renderReport({
      meta: { ...BASE_META, command: "diff" },
      driftMarkdown: "# Drift\n\n- Missing endpoint: GET /pets/{id}\n",
      loadamVersion: "0.2.2",
    });
    expect(html).toContain(">Drift findings<");
    expect(html).toContain("Missing endpoint");
  });

  it("renders contract failures section when provided", () => {
    const html = renderReport({
      meta: { ...BASE_META, command: "contract" },
      contractFailures: [
        { test: "test_get_pet_returns_200", message: "AssertionError: status was 500" },
      ],
      loadamVersion: "0.2.2",
    });
    expect(html).toContain(">Failed contract tests<");
    expect(html).toContain("test_get_pet_returns_200");
    expect(html).toContain("status was 500");
  });

  it("escapes HTML in user-controlled fields (XSS guard)", () => {
    const html = renderReport({
      meta: {
        ...BASE_META,
        spec: { ...BASE_META.spec, title: "<script>alert(1)</script>" },
        target: "https://evil.com/<img onerror=x>",
      },
      loadamVersion: "0.2.2",
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img onerror=x&gt;");
  });

  it("escapes </script> inside the inlined JSON payload", () => {
    const html = renderReport({
      meta: { ...BASE_META, flags: { malicious: "</script><img src=x>" } },
      loadamVersion: "0.2.2",
    });
    // The </script> sequence inside JSON must be escaped so it can't terminate the script tag.
    const dataIdx = html.indexOf('id="loadam-data"');
    const tail = html.slice(dataIdx);
    expect(tail.toLowerCase()).not.toContain("</script><img");
    expect(tail).toContain("<\\/script");
  });

  it("is fully self-contained — no external URLs except the GitHub footer link", () => {
    const html = renderReport({ meta: BASE_META, loadamVersion: "0.2.2" });
    // Strip the one allowlisted link.
    const stripped = html.replace(/https:\/\/github\.com\/DesmondSanctity\/loadam/g, "");
    expect(stripped).not.toMatch(/https?:\/\/(?!api\.example\.com)[^"\s]+/);
    expect(stripped).not.toContain("<script src");
    expect(stripped).not.toContain("<link rel");
  });

  it("handles missing optional fields gracefully", () => {
    const minimal: SessionMeta = {
      schemaVersion: 1,
      id: "2026-05-01T11-00-00-test-min",
      command: "test",
      flags: {},
      spec: { path: "/tmp/x.yaml", sha256: "0".repeat(64) },
      irDigest: "0".repeat(32),
      target: null,
      envVars: [],
      startedAt: "2026-05-01T11:00:00.000Z",
      artefacts: [],
    };
    const html = renderReport({ meta: minimal, loadamVersion: "0.2.2" });
    expect(html).toContain("Untitled API");
    expect(html).toContain("—"); // target placeholder
    expect(html).toContain("not run");
  });

  it("shows a 'Why this failed' panel that names the failure modes", () => {
    const k6: K6Summary = {
      metrics: { http_req_duration: { values: { "p(95)": 800, max: 1000 } } },
      root_group: {
        checks: {
          a: { name: "listPets 2xx", passes: 0, fails: 1 },
          b: { name: "getPet 2xx", passes: 1, fails: 0 },
        },
      },
    };
    const html = renderReport({
      meta: {
        ...BASE_META,
        exitCode: 99,
        thresholds: { passed: [], failed: ["http_req_failed: rate<0.05"] },
      },
      k6Summaries: { smoke: k6 },
      loadamVersion: "0.2.2",
    });
    expect(html).toContain("Why it failed");
    expect(html).toContain("Failed requests");
    expect(html).toContain("broke its limit of <code>&lt; 5%</code>");
  });

  it("labels the run with which mode(s) executed (smoke + load)", () => {
    const empty: K6Summary = { metrics: { http_req_duration: { values: { "p(95)": 50 } } } };
    const html = renderReport({
      meta: { ...BASE_META, flags: { mode: "both" } },
      k6Summaries: { smoke: empty, load: empty },
      loadamVersion: "0.2.2",
    });
    expect(html).toContain("Smoke + load test");
  });

  it("switches between runs, with the load run open first", () => {
    const dur: K6Summary = { metrics: { http_req_duration: { values: { "p(95)": 50, max: 80 } } } };
    const html = renderReport({
      meta: { ...BASE_META, flags: { mode: "both" } },
      k6Summaries: { smoke: dur, load: dur },
      loadamVersion: "0.2.2",
    });
    expect(html).toContain('data-active-run="load"');
    expect(html).toContain('data-run-tab="smoke"');
    expect(html).toContain('data-run-tab="load" aria-selected="true"');
    expect(html).toContain(
      '.report[data-active-run="smoke"] [data-run]:not([data-run="smoke"]){display:none}',
    );
    expect(html).not.toContain("<script src");
  });

  it("lists endpoints with problems first, with per-run numbers and checks", () => {
    const k6: K6Summary = {
      metrics: {
        http_req_duration: { values: { "p(95)": 200, max: 300 } },
        "loadam_op_latency{name:listPets}": { values: { "p(95)": 40 } },
        "loadam_op_latency{name:createPet}": { values: { "p(95)": 900 } },
        "loadam_op_status{name:createPet,bucket:5xx}": { values: { count: 1 } },
        "loadam_op_status{name:listPets,bucket:2xx}": { values: { count: 1 } },
      },
      root_group: {
        checks: {
          b: { name: "listPets 2xx-3xx", passes: 1, fails: 0 },
          a: { name: "createPet 2xx-3xx", passes: 0, fails: 1 },
        },
      },
    };
    const html = renderReport({
      meta: { ...BASE_META, exitCode: 99, thresholds: { passed: [], failed: [] } },
      k6Summaries: { smoke: k6 },
      operations: [
        { id: "listPets", method: "GET", path: "/pets" },
        { id: "createPet", method: "POST", path: "/pets" },
        { id: "login", method: "POST", path: "/auth/login" },
      ],
      loadamVersion: "0.2.2",
    });
    expect(html.indexOf('id="ep-createpet"')).toBeLessThan(html.indexOf('id="ep-listpets"'));
    expect(html).toContain("createPet 2xx-3xx");
    expect(html).toContain("1 failed of 2 endpoints");
    expect(html).toContain("1 endpoint wasn't called");
    expect(html).toContain('class="p95 hot"'); // the slowest endpoint is highlighted
    expect(html).toContain('data-tip="5xx: 1 (100.0%)"');
    expect(html).toContain('class="status status-bad">Failed<');
    // Long lists page ten at a time; search matches every word, in any order.
    expect(html).toContain('<nav class="pager js-only" aria-label="Endpoint pages" hidden>');
    expect(html).toContain("var PAGE=10");
    expect(html).toContain("query.split(/\\s+/)");
    expect(html).toContain('data-key="post /pets createpet "');
  });

  it("trusts the summary's thresholds over meta strings from older sessions", () => {
    const exported = {
      metrics: {
        http_req_duration: { "p(95)": 0.25, max: 120, thresholds: { "p(95)<1000": false } },
        http_reqs: { count: 10, rate: 1 },
      },
    } as unknown as K6Summary;
    const html = renderReport({
      meta: {
        ...BASE_META,
        thresholds: { passed: [], failed: ["load: http_req_duration: p(95)<1000"] },
      },
      k6Summaries: { load: exported },
      loadamVersion: "0.4.0",
    });
    expect(html).toContain('class="status status-ok">Passed<');
    expect(html).toContain("within limit: p95 &lt; 1.00 s");
    expect(html).toContain("0.25 ms");
    expect(html).toContain("Log scale");
  });

  it("turns drift markdown into findings, errors first", () => {
    const md = [
      "# Drift report — Pets",
      "",
      "## Findings",
      "",
      "### `GET /pets` — extra-property (⚠️ warning)",
      "",
      "Response has property `nick` the schema doesn't list.",
      "",
      "### `GET /pets/{id}` — status-undeclared (❌ error)",
      "",
      "Returned 500.",
      "",
      "```json",
      '{ "status": 500 }',
      "```",
      "",
      "## Skipped operations",
      "",
      "- `deletePet` — not a GET",
    ].join("\n");
    const html = renderReport({
      meta: {
        ...BASE_META,
        command: "diff",
        summary: { probed: 2, findings: 2, error: 1, warning: 1 },
      },
      driftMarkdown: md,
      loadamVersion: "0.4.0",
    });
    expect(html.indexOf("Returned 500.")).toBeLessThan(html.indexOf("<code>nick</code>"));
    expect(html).toContain("&quot;status&quot;: 500");
    expect(html).toContain("1 operation skipped");
    expect(html).toContain('class="status status-bad">Drift found<');
    expect(html).toContain("1 error: the API answered");
  });
});
