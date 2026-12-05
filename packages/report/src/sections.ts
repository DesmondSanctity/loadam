import {
  esc,
  fmtDuration,
  fmtInt,
  fmtMs,
  fmtPassRate,
  fmtPct,
  fmtPerSec,
  fmtWhen,
  isNum,
  plural,
  slug,
} from "./format.js";
import {
  type EndpointView,
  type Model,
  PASS_RATE_OK,
  PASS_RATE_WARN,
  type RunView,
  type Threshold,
  type Tone,
  type Unit,
  tierFor,
} from "./model.js";
import type { ContractFailure, SessionMeta } from "./types.js";

const REPO = "https://github.com/DesmondSanctity/loadam";

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

const MARK = `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" class="mark-bg"/><polyline points="4,23 10,23 12.5,19.5 15,23 18,9 21,23 28,23" fill="none" class="mark-line" stroke-width="2.5" stroke-linejoin="miter" stroke-miterlimit="10"/><rect x="15.5" y="2.5" width="5" height="5" fill="#C6FF3D"/></svg>`;

export function topBar(): string {
  return `<header class="top">
  <a class="brand" href="${REPO}" target="_blank" rel="noopener">${MARK}<span>loadam</span></a>
  <div class="top-actions js-only">
    <button type="button" class="btn" data-theme-toggle aria-label="Switch between light and dark">Theme</button>
    <button type="button" class="btn" data-loadam-download="html">Save report</button>
    <button type="button" class="btn" data-loadam-download="json">Raw data</button>
    <button type="button" class="btn" data-loadam-print>Print</button>
  </div>
</header>`;
}

export function kindLabel(meta: SessionMeta, runs: RunView[]): string {
  if (meta.command === "contract") return "Contract tests";
  if (meta.command === "diff") return "Drift check";
  const names = runs.map((r) => r.name);
  if (names.length > 0) {
    const words = names.map((n, i) => (i === 0 ? n.charAt(0).toUpperCase() + n.slice(1) : n));
    return `${words.join(" + ")} test`;
  }
  const mode = meta.flags.mode;
  return typeof mode === "string" && mode !== "skip" ? `${mode} test` : "Test rig";
}

// ---------------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------------

export function verdict(model: Model): string {
  const { meta, overall, runs } = model;
  const facts: Array<[string, string]> = [["Started", fmtWhen(meta.startedAt)]];
  if (isNum(meta.durationMs)) facts.push(["Took", fmtDuration(meta.durationMs)]);
  const vus = model.primary?.vus;
  if (isNum(vus) && vus > 0) facts.push(["Virtual users", fmtInt(vus)]);
  if (isNum(meta.exitCode)) facts.push(["Exit code", String(meta.exitCode)]);

  const reasons = whyLines(model);
  return `<section class="verdict tone-${overall.tone}" aria-labelledby="title">
  <p class="eyebrow">${esc(kindLabel(meta, runs))} <span class="dim">against</span> <code>${esc(meta.target ?? "—")}</code></p>
  <h1 id="title">${esc(meta.spec.title ?? "Untitled API")}${meta.spec.version ? ` <span class="ver">${esc(meta.spec.version)}</span>` : ""}</h1>
  <div class="verdict-row">
    <span class="status status-${overall.tone}">${esc(overall.label.charAt(0).toUpperCase() + overall.label.slice(1))}</span>
    <p class="verdict-text">${verdictSentence(model)}</p>
  </div>
  ${
    reasons.length > 0
      ? `<div class="why"><h2 class="why-h">${overall.tone === "bad" ? "Why it failed" : "Worth a look"}</h2><ul>${reasons.map((r) => `<li>${r}</li>`).join("")}</ul></div>`
      : ""
  }
  <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
</section>`;
}

function verdictSentence(model: Model): string {
  const { meta, endpoints, primary } = model;
  const s = meta.summary ?? {};
  if (meta.command === "diff") {
    const probed = Number(s.probed ?? 0);
    const findings = Number(s.findings ?? 0);
    if (findings === 0)
      return `The live API matches the spec on all ${plural(probed, "probed operation")}.`;
    const parts = [
      Number(s.error) > 0 ? plural(Number(s.error), "error") : "",
      Number(s.warning) > 0 ? plural(Number(s.warning), "warning") : "",
      Number(s.info) > 0 ? `${fmtInt(Number(s.info))} info` : "",
    ].filter(Boolean);
    return `${plural(findings, "difference")} between the spec and the live API across ${plural(probed, "probed operation")}: ${parts.join(", ")}.`;
  }
  if (meta.command === "contract") {
    if (isNum(s.tests)) {
      const failed = Number(s.failed ?? model.contractFailures.length);
      return failed > 0
        ? `${fmtInt(failed)} of ${plural(s.tests, "test")} failed.`
        : `All ${plural(s.tests, "test")} passed${Number(s.skipped) > 0 ? `, ${fmtInt(Number(s.skipped))} skipped` : ""}.`;
    }
    const why = typeof s.skipped === "string" ? ` (${esc(s.skipped)})` : "";
    return `The suite was generated but not run${why}.`;
  }
  if (s.authPreflight === "failed")
    return "The credentials were rejected before any load was sent, so nothing was measured.";
  if (!primary) {
    const why = typeof s.skipped === "string" ? ` (${esc(s.skipped)})` : "";
    return `The rig was generated but not run${why}.`;
  }
  const ran = endpoints.filter((e) => e.tone !== "muted");
  const notRun = endpoints.length - ran.length;
  const bad = ran.filter((e) => e.tone === "bad").length;
  const warn = ran.filter((e) => e.tone === "warn").length;
  const parts: string[] = [];
  if (ran.length > 0) {
    if (bad === 0 && warn === 0)
      parts.push(`All ${plural(ran.length, "endpoint")} that ran passed.`);
    else {
      const bits = [bad ? `${fmtInt(bad)} failed` : "", warn ? `${fmtInt(warn)} flaky` : ""];
      parts.push(`${bits.filter(Boolean).join(" and ")} of ${plural(ran.length, "endpoint")}.`);
    }
  }
  const nums: string[] = [];
  if (isNum(primary.requests))
    nums.push(
      `${plural(primary.requests, "request")}${isNum(primary.rps) ? ` at ${fmtPerSec(primary.rps)}` : ""}`,
    );
  if (isNum(primary.p95)) nums.push(`p95 ${fmtMs(primary.p95)}`);
  if (isNum(primary.errRate)) nums.push(`${fmtPct(primary.errRate)} failed`);
  if (nums.length > 0)
    parts.push(
      `${model.runs.length > 1 ? `The ${esc(primary.name)} run: ` : ""}${nums.join(", ")}.`,
    );
  if (notRun > 0)
    parts.push(
      notRun === 1 ? "1 endpoint wasn't called." : `${fmtInt(notRun)} endpoints weren't called.`,
    );
  return parts.join(" ") || "No requests were recorded.";
}

function whyLines(model: Model): string[] {
  if (model.overall.tone === "ok" || model.overall.tone === "muted") return [];
  const out: string[] = [];
  const failed = model.thresholds.filter((t) => !t.ok);
  const multi = model.runs.length > 1;
  for (const t of failed.slice(0, 4)) {
    out.push(
      `${multi && t.run ? `<span class="dim">${esc(t.run)}:</span> ` : ""}${esc(metricName(t.metric))} ${thresholdSentence(t)}`,
    );
  }
  if (failed.length > 4)
    out.push(`${fmtInt(failed.length - 4)} more thresholds failed (listed below).`);
  const badEps = [
    ...model.endpoints.filter((e) => e.tone === "bad"),
    ...model.endpoints.filter((e) => e.tone === "warn"),
  ];
  for (const e of badEps.slice(0, 3)) {
    out.push(
      `<a href="#${esc(e.slug)}" data-open-endpoint="${esc(e.slug)}"><span class="m">${esc(e.op.method.toUpperCase())}</span> <code>${esc(e.op.path)}</code></a> ${esc(e.label)}: ${esc(fmtPassRate(e.rate))} of checks passed`,
    );
  }
  if (badEps.length > 3) out.push(`${fmtInt(badEps.length - 3)} more endpoints need a look.`);
  for (const r of model.runs) {
    if (isNum(r.rejected) && r.rejected > 0)
      out.push(
        `${multi ? `<span class="dim">${esc(r.name)}:</span> ` : ""}${plural(r.rejected, "request")} rejected with 401 or 403 after a token renewal.`,
      );
  }
  if (model.meta.command === "diff") {
    const errors = Number(model.meta.summary?.error ?? 0);
    const warnings = Number(model.meta.summary?.warning ?? 0);
    if (errors > 0)
      out.push(
        `${plural(errors, "error")}: the API answered in a way the spec doesn't allow (listed below).`,
      );
    else if (warnings > 0)
      out.push(
        `${plural(warnings, "warning")}: responses that differ from the spec (listed below).`,
      );
  }
  if (model.contractFailures.length > 0)
    out.push(`${plural(model.contractFailures.length, "contract test")} failed (listed below).`);
  if (model.meta.summary?.authPreflight === "failed")
    out.push("The auth check before the run failed. Check the credentials in your env vars.");
  if (out.length === 0 && isNum(model.meta.exitCode) && model.meta.exitCode !== 0)
    out.push(`The process exited with code <code>${model.meta.exitCode}</code>.`);
  return out;
}

// ---------------------------------------------------------------------------
// Run switcher + stat tiles
// ---------------------------------------------------------------------------

export function runSwitcher(model: Model): string {
  if (model.runs.length < 2) return "";
  return `<div class="runs js-only" role="tablist" aria-label="Run">
  ${model.runs
    .map(
      (r) =>
        `<button type="button" role="tab" class="run-tab" data-run-tab="${esc(r.slug)}" aria-selected="${r === model.primary}">${esc(r.name)}</button>`,
    )
    .join("")}
</div>`;
}

interface Tile {
  label: string;
  value: string;
  sub?: string;
  tone?: Tone;
}

const TILE_METRIC: Record<string, string> = {
  http_reqs: "Requests",
  http_req_duration: "p95 latency",
  http_req_failed: "Failed requests",
  checks: "Checks passed",
};

export function tiles(model: Model): string {
  const { meta, runs } = model;
  if (runs.length > 0) {
    return runs
      .map((r) => {
        const list: Tile[] = [];
        const lim = (metric: string) => tileLimit(r, metric);
        if (isNum(r.requests))
          list.push({ label: "Requests", value: fmtInt(r.requests), ...lim("http_reqs") });
        if (isNum(r.rps)) list.push({ label: "Throughput", value: fmtPerSec(r.rps) });
        if (isNum(r.p95))
          list.push({ label: "p95 latency", value: fmtMs(r.p95), ...lim("http_req_duration") });
        if (isNum(r.errRate))
          list.push({
            label: "Failed requests",
            value: fmtPct(r.errRate),
            ...lim("http_req_failed"),
          });
        if (r.checks)
          list.push({
            label: "Checks passed",
            value: fmtPassRate(r.checks.passes / r.checks.total) || "—",
            sub: `${fmtInt(r.checks.passes)} of ${fmtInt(r.checks.total)}`,
            ...lim("checks"),
          });
        if (isNum(r.renewals) && r.renewals > 0)
          list.push({
            label: "Token renewals",
            value: fmtInt(r.renewals),
            sub: "fetched before expiry or after a 401",
          });
        if (isNum(r.rejected) && r.rejected > 0)
          list.push({
            label: "Auth rejected",
            value: fmtInt(r.rejected),
            sub: "401/403 after renewal",
            tone: "bad",
          });
        return tileGrid(list, r.slug);
      })
      .join("");
  }
  const s = meta.summary ?? {};
  const list: Tile[] = [];
  if (meta.command === "contract") {
    for (const [k, label] of [
      ["tests", "Tests"],
      ["passed", "Passed"],
      ["failed", "Failed"],
      ["skipped", "Skipped"],
      ["operations", "Operations"],
      ["files", "Test files"],
    ] as const)
      if (isNum(s[k]))
        list.push({
          label,
          value: fmtInt(s[k] as number),
          tone: k === "failed" && Number(s[k]) > 0 ? "bad" : undefined,
        });
  } else if (meta.command === "diff") {
    for (const [k, label] of [
      ["probed", "Probed"],
      ["findings", "Findings"],
      ["error", "Errors"],
      ["warning", "Warnings"],
      ["info", "Info"],
      ["skipped", "Skipped"],
    ] as const)
      if (isNum(s[k]))
        list.push({
          label,
          value: fmtInt(s[k] as number),
          tone: k === "error" && Number(s[k]) > 0 ? "bad" : undefined,
        });
  } else {
    for (const [k, v] of Object.entries(s))
      if (isNum(v)) list.push({ label: humanize(k), value: fmtInt(v) });
  }
  return list.length > 0 ? tileGrid(list) : "";
}

function tileLimit(r: RunView, metric: string): Partial<Tile> {
  const t = r.thresholds.find((x) => x.metric === metric);
  if (!t) return {};
  return {
    sub: `${t.ok ? "within" : "over"} limit: ${ruleText(t)}`,
    tone: t.ok ? undefined : "bad",
  };
}

function tileGrid(list: Tile[], run?: string): string {
  if (list.length === 0) return "";
  return `<div class="tiles"${run ? ` data-run="${esc(run)}"` : ""}>${list
    .map(
      (t) =>
        `<div class="tile${t.tone ? ` tile-${t.tone}` : ""}"><div class="tile-l">${esc(t.label)}</div><div class="tile-v">${esc(t.value)}</div>${t.sub ? `<div class="tile-s">${esc(t.sub)}</div>` : ""}</div>`,
    )
    .join("")}</div>`;
}

// ---------------------------------------------------------------------------
// Latency ladder
// ---------------------------------------------------------------------------

const LADDER: Array<[string, string]> = [
  ["min", "min"],
  ["med", "median"],
  ["p(90)", "p90"],
  ["p(95)", "p95"],
  ["p(99)", "p99"],
  ["max", "max"],
];

export function latency(model: Model): string {
  const blocks = model.runs.map((r) => latencyBlock(r)).filter(Boolean);
  if (blocks.length === 0) return "";
  return `<section class="panel" aria-labelledby="lat-h">
  <div class="panel-h"><h2 id="lat-h">Latency</h2><p class="panel-sub">How long requests took, across all endpoints.</p></div>
  ${blocks.join("")}
</section>`;
}

function latencyBlock(r: RunView): string {
  const d = r.latency;
  if (!d) return "";
  const rows = LADDER.filter(([k]) => isNum(d[k]));
  if (rows.length < 2) return "";
  const limitT = r.thresholds.find((t) => t.metric === "http_req_duration" && isNum(t.limit));
  const limit = limitT?.limit;
  const values = rows.map(([k]) => d[k] as number);
  const positive = values.filter((v) => v > 0);
  const hiRaw = Math.max(...values, limit ?? 0);
  const loRaw = positive.length ? Math.min(...positive) : 0;
  const log = loRaw > 0 && hiRaw / loRaw > 50;
  let lo = 0;
  let hi = hiRaw * 1.08;
  let pos: (v: number) => number;
  let ticks: number[];
  if (log) {
    lo = 10 ** Math.floor(Math.log10(loRaw));
    hi = 10 ** Math.ceil(Math.log10(hiRaw * 1.0001));
    const span = Math.log10(hi) - Math.log10(lo);
    pos = (v) => (v <= lo ? 0 : ((Math.log10(v) - Math.log10(lo)) / span) * 100);
    ticks = [];
    for (let t = lo; t <= hi * 1.0001; t *= 10) ticks.push(t);
  } else {
    const step = niceStep(hi / 4);
    hi = Math.ceil(hi / step) * step;
    pos = (v) => (v / hi) * 100;
    ticks = [];
    for (let t = 0; t <= hi + step / 2; t += step) ticks.push(t);
  }
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const bars = rows
    .map(([k, label]) => {
      const v = d[k] as number;
      const w = clamp(pos(v));
      const hot = k === "p(95)";
      return `<div class="lad-row${hot ? " hot" : ""}" data-tip="${esc(label)}: ${esc(fmtMs(v))}"><span class="lad-l">${esc(label)}</span><span class="lad-track"><i style="width:${Math.max(w, 0.6).toFixed(2)}%"></i></span><span class="lad-v">${esc(fmtMs(v))}</span></div>`;
    })
    .join("");
  const grid = ticks
    .map(
      (t) =>
        `<span class="lad-tick" style="left:${clamp(pos(t)).toFixed(2)}%"><b>${esc(fmtTick(t))}</b></span>`,
    )
    .join("");
  const limitLine = isNum(limit)
    ? `<span class="lad-limit${limitT?.ok ? "" : " over"}" style="left:${clamp(pos(limit)).toFixed(2)}%"><b>p95 limit ${esc(fmtMs(limit))}</b></span>`
    : "";
  return `<div class="ladder" data-run="${esc(r.slug)}">
    <div class="lad-plot">${bars}<div class="lad-overlay" aria-hidden="true">${grid}${limitLine}</div></div>
    <p class="note">${log ? "Log scale: each gridline is ten times the one before, so fast and slow requests fit on one chart. " : ""}${isNum(d.avg) ? `Average ${esc(fmtMs(d.avg))}.` : ""}</p>
  </div>`;
}

/** Axis labels: round numbers need no decimals (`1 ms`, `0.1 ms`, `2 s`). */
function fmtTick(v: number): string {
  if (v >= 1000) return `${Number((v / 1000).toPrecision(3))} s`;
  return `${Number(v.toPrecision(3))} ms`;
}

function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

const TONE_RANK: Record<Tone, number> = { bad: 0, warn: 1, ok: 2, muted: 3 };
const BUCKETS = ["2xx", "3xx", "4xx", "5xx", "1xx"];

export function endpoints(model: Model): string {
  const eps = model.endpoints;
  if (eps.length === 0) return "";
  const runs = model.runs;
  const counts = { bad: 0, warn: 0, ok: 0, muted: 0 };
  for (const e of eps) counts[e.tone]++;
  // Problems first; spec order within a tier.
  const sorted = eps
    .map((e, i) => ({ e, i }))
    .sort((a, b) => TONE_RANK[a.e.tone] - TONE_RANK[b.e.tone] || a.i - b.i)
    .map((x) => x.e);
  // One p95 scale per run, so bar lengths compare across rows.
  const maxP95: Record<string, number> = {};
  const slowest: Record<string, string> = {};
  for (const r of runs) {
    let max = 0;
    for (const e of eps) {
      const p = e.runs[r.name]?.p95;
      if (isNum(p) && p > max) {
        max = p;
        slowest[r.name] = e.slug;
      }
    }
    maxP95[r.name] = max;
  }

  const sub = [
    plural(eps.length, "endpoint"),
    counts.ok ? `${fmtInt(counts.ok)} passed` : "",
    counts.warn ? `${fmtInt(counts.warn)} flaky` : "",
    counts.bad ? `${fmtInt(counts.bad)} failed` : "",
    counts.muted ? `${fmtInt(counts.muted)} not run` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const chip = (key: string, label: string, n: number) =>
    `<button type="button" class="chip" data-filter="${key}" aria-pressed="${key === "all"}"${n === 0 && key !== "all" ? " disabled" : ""}>${label} <span>${fmtInt(n)}</span></button>`;

  const rows = sorted.map((e) => endpointRow(e, runs, maxP95, slowest)).join("");
  const hasRuns = runs.length > 0;
  return `<section class="panel" id="endpoints" aria-labelledby="ep-h">
  <div class="panel-h"><h2 id="ep-h">Endpoints</h2><p class="panel-sub">${esc(sub)}</p></div>
  <div class="toolbar js-only">
    <div class="chips" role="group" aria-label="Show">
      ${chip("all", "All", eps.length)}${chip("bad", "Failed", counts.bad)}${chip("warn", "Flaky", counts.warn)}${chip("ok", "Passed", counts.ok)}${chip("muted", "Not run", counts.muted)}
    </div>
    <label class="search"><span class="sr">Find an endpoint</span><input type="search" placeholder="Search path, method or operation" data-ep-search autocomplete="off"></label>
    <label class="sort-m"><span class="sr">Sort by</span><select data-ep-sort-select>
      <option value="result">Sort: result</option><option value="p95">Sort: slowest</option><option value="reqs">Sort: most requests</option><option value="path">Sort: path</option>
    </select></label>
  </div>
  <div class="table-wrap">
  <table class="ep-table">
    <caption class="sr">Endpoints, ${esc(sub)}. Select a row for its checks and status codes.</caption>
    <thead><tr>
      <th scope="col"><button type="button" data-sort="path">Endpoint</button></th>
      <th scope="col" aria-sort="ascending"><button type="button" data-sort="result">Result</button></th>
      ${
        hasRuns
          ? `<th scope="col" class="num"><button type="button" data-sort="reqs">Requests</button></th>
      <th scope="col" class="c-p95h"><button type="button" data-sort="p95">p95</button></th>
      <th scope="col" class="c-codesh">Status codes</th>`
          : ""
      }
      <th scope="col" class="c-x"><span class="sr">Details</span></th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="empty" hidden>No endpoints match. Clear the search or pick another filter.</p>
  </div>
  <nav class="pager js-only" aria-label="Endpoint pages" hidden><p class="pager-info" aria-live="polite"></p><div class="pager-btns"></div></nav>
  <p class="note">Passed means at least ${PASS_RATE_OK * 100}% of an endpoint's checks held, flaky ${PASS_RATE_WARN * 100}–${PASS_RATE_OK * 100}%, failed below ${PASS_RATE_WARN * 100}%. Login and logout calls aren't part of the measured run.${hasRuns ? ` <span class="legend"><i class="b2"></i>2xx <i class="b3"></i>3xx <i class="b4"></i>4xx <i class="b5"></i>5xx</span>` : ""}</p>
</section>`;
}

function endpointRow(
  e: EndpointView,
  runs: RunView[],
  maxP95: Record<string, number>,
  slowest: Record<string, string>,
): string {
  const m = e.op.method.toUpperCase();
  const perRun = (fn: (r: RunView) => string) =>
    runs.map((r) => `<span class="per" data-run="${esc(r.slug)}">${fn(r)}</span>`).join("");
  const dataAttrs = runs
    .map((r) => {
      const x = e.runs[r.name];
      return ` data-reqs-${esc(r.slug)}="${x?.total ?? 0}" data-p95-${esc(r.slug)}="${isNum(x?.p95) ? x.p95 : -1}"`;
    })
    .join("");
  const cells = runs.length
    ? `<td class="num c-reqs" data-label="Requests">${perRun((r) => {
        const t = e.runs[r.name]?.total ?? 0;
        return t > 0 ? fmtInt(t) : `<span class="dim">—</span>`;
      })}</td>
      <td class="c-p95" data-label="p95">${perRun((r) => {
        const p = e.runs[r.name]?.p95;
        if (!isNum(p)) return `<span class="dim">—</span>`;
        const max = maxP95[r.name] || 1;
        const hot = slowest[r.name] === e.slug && runs.length > 0;
        return `<span class="p95${hot ? " hot" : ""}" data-tip="p95 ${esc(fmtMs(p))}${hot ? " · slowest endpoint" : ""}"><span class="p95-v">${esc(fmtMs(p))}</span><span class="p95-track"><i style="width:${Math.max((p / max) * 100, 1).toFixed(2)}%"></i></span></span>`;
      })}</td>
      <td class="c-codes" data-label="Status codes">${perRun((r) => codeBar(e.runs[r.name]?.buckets ?? {}))}</td>`
    : "";
  return `<tr class="ep-row" id="${esc(e.slug)}" data-state="${e.tone}" data-rank="${TONE_RANK[e.tone]}" data-rate="${isNum(e.rate) ? e.rate : -1}" data-key="${esc(`${m} ${e.op.path} ${e.op.id} ${e.op.summary ?? ""}`.toLowerCase())}" data-path="${esc(e.op.path)}"${dataAttrs} tabindex="0" aria-expanded="false" aria-controls="${esc(e.slug)}-d">
      <td class="c-ep"><span class="m">${esc(m)}</span><code class="path">${esc(e.op.path)}</code>${e.op.summary ? `<span class="ep-sum">${esc(e.op.summary)}</span>` : ""}</td>
      <td class="c-res" data-label="Result"><span class="pill pill-${e.tone}">${esc(e.label)}</span>${isNum(e.rate) ? `<span class="rate">${esc(fmtPassRate(e.rate))}</span>` : ""}</td>
      ${cells}
      <td class="c-x" aria-hidden="true"><span class="chev"></span></td>
    </tr>
    <tr class="ep-detail" id="${esc(e.slug)}-d"><td colspan="${runs.length ? 6 : 3}">${endpointDetail(e, runs)}</td></tr>`;
}

function codeBar(buckets: Record<string, number>): string {
  const total = Object.values(buckets).reduce((a, b) => a + b, 0);
  if (total === 0) return `<span class="dim">—</span>`;
  const segs = BUCKETS.filter((b) => (buckets[b] ?? 0) > 0)
    .map((b) => {
      const n = buckets[b] ?? 0;
      const pct = (n / total) * 100;
      return `<i class="b${b[0]}" style="flex-grow:${pct.toFixed(3)}" data-tip="${b}: ${fmtInt(n)} (${pct < 0.1 ? "<0.1" : pct.toFixed(1)}%)"></i>`;
    })
    .join("");
  const share2 = ((buckets["2xx"] ?? 0) + (buckets["3xx"] ?? 0)) / total;
  return `<span class="codes" role="img" aria-label="${esc(
    BUCKETS.filter((b) => buckets[b])
      .map((b) => `${b} ${fmtInt(buckets[b] ?? 0)}`)
      .join(", "),
  )}">${segs}</span><span class="codes-n">${share2 >= 0.9995 ? "all 2xx/3xx" : `${fmtPassRate(share2) || "0%"} 2xx/3xx`}</span>`;
}

function endpointDetail(e: EndpointView, runs: RunView[]): string {
  const blocks: string[] = [];
  if (e.checks.length > 0) {
    blocks.push(
      `<div class="d-block"><h3>Checks</h3><table class="mini"><thead><tr>${runs.length > 1 ? "<th>Run</th>" : ""}<th>Check</th><th class="num">Held</th><th class="num">Rate</th></tr></thead><tbody>${e.checks
        .map((c) => {
          const [tone] = tierFor(c.total > 0 ? c.passes / c.total : null);
          return `<tr>${runs.length > 1 ? `<td>${esc(c.run)}</td>` : ""}<td><code>${esc(c.name)}</code></td><td class="num">${fmtInt(c.passes)} / ${fmtInt(c.total)}</td><td class="num"><span class="dot dot-${tone}"></span>${esc(fmtPassRate(c.total ? c.passes / c.total : null))}</td></tr>`;
        })
        .join("")}</tbody></table></div>`,
    );
  } else {
    blocks.push(
      `<div class="d-block"><h3>Checks</h3><p class="dim">This endpoint wasn't called in the run. Logins, logouts and operations loadam couldn't build a request for are left out.</p></div>`,
    );
  }
  const withCodes = runs.filter((r) => (e.runs[r.name]?.total ?? 0) > 0);
  if (withCodes.length > 0) {
    blocks.push(
      `<div class="d-block"><h3>Responses</h3><table class="mini"><thead><tr>${runs.length > 1 ? "<th>Run</th>" : ""}<th>Status</th><th class="num">Count</th><th class="num">Share</th></tr></thead><tbody>${withCodes
        .flatMap((r) => {
          const x = e.runs[r.name];
          if (!x) return [];
          return BUCKETS.filter((b) => (x.buckets[b] ?? 0) > 0).map(
            (b) =>
              `<tr>${runs.length > 1 ? `<td>${esc(r.name)}</td>` : ""}<td><i class="sw b${b[0]}"></i>${b}</td><td class="num">${fmtInt(x.buckets[b])}</td><td class="num">${(((x.buckets[b] ?? 0) / x.total) * 100).toFixed(1)}%</td></tr>`,
          );
        })
        .join("")}${withCodes
        .map((r) => {
          const p = e.runs[r.name]?.p95;
          return isNum(p)
            ? `<tr class="sum">${runs.length > 1 ? `<td>${esc(r.name)}</td>` : ""}<td>p95 latency</td><td class="num" colspan="2">${esc(fmtMs(p))}</td></tr>`
            : "";
        })
        .join("")}</tbody></table></div>`,
    );
  }
  const tags = (e.op.tags ?? []).map((t) => `<span class="tag">${esc(t)}</span>`).join("");
  blocks.push(
    `<div class="d-block d-op"><h3>Operation</h3><p><code>${esc(e.op.id)}</code></p>${tags ? `<p class="tags">${tags}</p>` : ""}</div>`,
  );
  return `<div class="detail">${blocks.join("")}</div>`;
}

// ---------------------------------------------------------------------------
// Thresholds not already shown on a tile
// ---------------------------------------------------------------------------

export function thresholdsTable(model: Model): string {
  const onTiles = model.runs.length > 0 ? new Set(Object.keys(TILE_METRIC)) : new Set<string>();
  const list = model.thresholds.filter((t) => !onTiles.has(t.metric));
  if (list.length === 0) return "";
  const multi = new Set(list.map((t) => t.run)).size > 1;
  const failed = list.filter((t) => !t.ok).length;
  return `<section class="panel" aria-labelledby="thr-h">
  <div class="panel-h"><h2 id="thr-h">Thresholds</h2><p class="panel-sub">${failed ? `${fmtInt(failed)} of ${fmtInt(list.length)} failed` : `All ${fmtInt(list.length)} held`}</p></div>
  <div class="table-wrap"><table class="mini thr">
    <thead><tr>${multi ? "<th>Run</th>" : ""}<th>Metric</th><th>Limit</th><th class="num">Measured</th><th>Result</th></tr></thead>
    <tbody>${[...list]
      .sort((a, b) => Number(a.ok) - Number(b.ok))
      .map(
        (t) =>
          `<tr>${multi ? `<td>${esc(t.run)}</td>` : ""}<td>${esc(metricName(t.metric))}<br><code class="dim">${esc(t.metric)}</code></td><td><code>${esc(t.expr || "—")}</code></td><td class="num">${isNum(t.measured) ? esc(fmtUnit(t.measured, t.unit)) : "—"}</td><td><span class="pill pill-${t.ok ? "ok" : "bad"}">${t.ok ? "held" : "failed"}</span></td></tr>`,
      )
      .join("")}</tbody>
  </table></div>
</section>`;
}

const METRIC_NAMES: Record<string, string> = {
  http_req_duration: "Latency",
  http_req_failed: "Failed requests",
  http_reqs: "Requests",
  checks: "Checks",
  iteration_duration: "Iteration time",
  loadam_auth_rejected: "Auth rejections",
  loadam_auth_refreshes: "Token renewals",
};

function metricName(metric: string): string {
  const base = metric.replace(/\{.*$/, "");
  return METRIC_NAMES[base] ?? humanize(base);
}

const STAT_NAMES: Record<string, string> = {
  "p(90)": "p90",
  "p(95)": "p95",
  "p(99)": "p99",
  med: "median",
};

function limitText(t: Threshold): string {
  const op = t.op === ">=" ? "≥" : t.op === "<=" ? "≤" : t.op === "!=" ? "≠" : t.op;
  return `${op} ${fmtUnit(t.limit ?? 0, t.unit)}`;
}

function statLabel(t: Threshold): string {
  if (!t.stat || t.unit === "pct") return "";
  return STAT_NAMES[t.stat] ?? t.stat;
}

/** `p95 < 500 ms`, `< 5%`: the rule in words a reader expects. */
function ruleText(t: Threshold): string {
  if (!t.stat || !isNum(t.limit)) return t.expr;
  const stat = statLabel(t);
  return `${stat ? `${stat} ` : ""}${limitText(t)}`;
}

/** Follows the metric name: `p95 was 2.10 s; the limit is < 2.00 s.` */
function thresholdSentence(t: Threshold): string {
  if (!t.stat || !isNum(t.limit)) return `failed its threshold <code>${esc(t.expr)}</code>.`;
  const stat = statLabel(t);
  const lim = `<code>${esc(limitText(t))}</code>`;
  if (!isNum(t.measured)) return `${stat ? `${esc(stat)} ` : ""}broke its limit of ${lim}.`;
  return `${stat ? `${esc(stat)} ` : ""}was ${esc(fmtUnit(t.measured, t.unit))}; the limit is ${lim}.`;
}

function fmtUnit(n: number, unit: Unit): string {
  if (unit === "ms") return fmtMs(n);
  if (unit === "pct") {
    const pct = n * 100;
    return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(2)}%`;
  }
  return fmtInt(n);
}

function humanize(k: string): string {
  const s = k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_.]+/g, " ")
    .trim()
    .toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------------------
// Drift and contract findings
// ---------------------------------------------------------------------------

interface DriftItem {
  method: string;
  path: string;
  kind: string;
  severity: "error" | "warning" | "info";
  message: string;
  details?: string;
}

/** Read back the structure `loadam diff` writes into drift.md. */
export function parseDrift(md: string): { items: DriftItem[]; skipped: string[] } | null {
  const items: DriftItem[] = [];
  const skipped: string[] = [];
  const lines = md.split("\n");
  let cur: DriftItem | null = null;
  let inSkipped = false;
  let inCode = false;
  let code: string[] = [];
  for (const line of lines) {
    if (inCode) {
      if (line.startsWith("```")) {
        inCode = false;
        if (cur) cur.details = code.join("\n");
        code = [];
      } else code.push(line);
      continue;
    }
    const h = /^### `([A-Z]+) ([^`]+)` — (.+?) \((.+)\)\s*$/.exec(line);
    if (h) {
      const sev = /error/.test(h[4] ?? "") ? "error" : /warn/.test(h[4] ?? "") ? "warning" : "info";
      cur = { method: h[1] ?? "", path: h[2] ?? "", kind: h[3] ?? "", severity: sev, message: "" };
      items.push(cur);
      inSkipped = false;
      continue;
    }
    if (/^## Skipped/.test(line)) {
      inSkipped = true;
      cur = null;
      continue;
    }
    if (line.startsWith("```")) {
      inCode = true;
      continue;
    }
    if (inSkipped && line.startsWith("- ")) {
      skipped.push(line.slice(2));
      continue;
    }
    if (cur && line.trim() && !line.startsWith("#"))
      cur.message += (cur.message ? " " : "") + line.trim();
  }
  if (items.length === 0 && !/No drift detected/.test(md) && skipped.length === 0) return null;
  return { items, skipped };
}

function inlineMd(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

export function drift(md: string | undefined): string {
  if (!md) return "";
  const parsed = parseDrift(md);
  if (!parsed) {
    return `<section class="panel" aria-labelledby="drift-h"><div class="panel-h"><h2 id="drift-h">Drift findings</h2></div><pre class="raw">${esc(md)}</pre></section>`;
  }
  const { items, skipped } = parsed;
  const order = { error: 0, warning: 1, info: 2 } as const;
  const tone = { error: "bad", warning: "warn", info: "muted" } as const;
  const list = items
    .sort((a, b) => order[a.severity] - order[b.severity])
    .map(
      (f) => `<li class="finding">
      <div class="finding-h"><span class="pill pill-${tone[f.severity]}">${f.severity}</span><span class="m">${esc(f.method)}</span><code class="path">${esc(f.path)}</code><span class="dim">${esc(f.kind)}</span></div>
      <p>${inlineMd(f.message)}</p>
      ${f.details ? `<details><summary>Details</summary><pre>${esc(f.details)}</pre></details>` : ""}
    </li>`,
    )
    .join("");
  return `<section class="panel" aria-labelledby="drift-h">
  <div class="panel-h"><h2 id="drift-h">Drift findings</h2><p class="panel-sub">${items.length ? plural(items.length, "finding") : "None"}</p></div>
  ${items.length ? `<ul class="findings">${list}</ul>` : `<p class="dim">The spec and the live API agree on every probed operation.</p>`}
  ${skipped.length ? `<details class="skipped"><summary>${plural(skipped.length, "operation")} skipped</summary><ul>${skipped.map((s) => `<li>${inlineMd(s)}</li>`).join("")}</ul></details>` : ""}
</section>`;
}

export function contract(failures: ContractFailure[]): string {
  if (failures.length === 0) return "";
  return `<section class="panel" aria-labelledby="ct-h">
  <div class="panel-h"><h2 id="ct-h">Failed contract tests</h2><p class="panel-sub">${plural(failures.length, "test")}</p></div>
  <ul class="findings">${failures
    .map((f) => {
      const first = (f.message ?? "").split("\n").find((l) => l.trim()) ?? "";
      return `<li class="finding">
      <div class="finding-h"><span class="pill pill-bad">failed</span><code class="path">${esc(f.test)}</code></div>
      ${first ? `<p>${esc(first.length > 220 ? `${first.slice(0, 220)}…` : first)}</p>` : ""}
      ${f.message && f.message.trim() !== first.trim() ? `<details><summary>Full output</summary><pre>${esc(f.message)}</pre></details>` : ""}
    </li>`;
    })
    .join("")}</ul>
</section>`;
}

// ---------------------------------------------------------------------------
// Run details + footer
// ---------------------------------------------------------------------------

export function runDetails(meta: SessionMeta): string {
  const rows: Array<[string, string]> = [
    ["Session", `<code>${esc(meta.id)}</code>`],
    ["Spec", `<code>${esc(meta.spec.path)}</code>`],
    ["Spec SHA-256", `<code>${esc(meta.spec.sha256.slice(0, 16))}…</code>`],
    ["IR digest", `<code>${esc(meta.irDigest.slice(0, 16))}…</code>`],
    ["Started", esc(meta.startedAt)],
  ];
  if (meta.endedAt) rows.push(["Ended", esc(meta.endedAt)]);
  if (isNum(meta.exitCode)) rows.push(["Exit code", String(meta.exitCode)]);
  if (meta.envVars.length > 0)
    rows.push(["Env vars", meta.envVars.map((e) => `<code>${esc(e)}</code>`).join(" ")]);
  for (const [k, v] of Object.entries(meta.flags))
    rows.push([
      `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
      `<code>${esc(String(v))}</code>`,
    ]);
  return `<details class="panel run-details">
  <summary><h2>Run details</h2><span class="panel-sub">Session, spec, flags and env var names</span></summary>
  <dl class="kv">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>
</details>`;
}

export function footer(meta: SessionMeta, version: string): string {
  return `<footer class="foot">Made by <a href="${REPO}" target="_blank" rel="noopener">loadam ${esc(version)}</a> · session schema v${meta.schemaVersion} · IR <code>${esc(meta.irDigest.slice(0, 12))}</code> · works offline</footer>`;
}

/** CSS that shows only the active run's numbers. */
export function runStyles(model: Model): string {
  if (model.runs.length < 2) return "";
  return model.runs
    .map(
      (r) =>
        `.report[data-active-run="${r.slug}"] [data-run]:not([data-run="${r.slug}"]){display:none}`,
    )
    .join("\n");
}

export { slug };
