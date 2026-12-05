/**
 * Loadam HTML report renderer.
 *
 * Pure function: takes session meta + the artefact files we know how to
 * surface, returns one self-contained HTML file. No external resources and
 * no fetch. All data is also inlined as JSON in a
 * `<script type="application/json" id="loadam-data">` tag so other tools can
 * read it back out of the file.
 */

import { esc, escScript } from "./format.js";
import { buildModel } from "./model.js";
import { BODY_SCRIPT, HEAD_SCRIPT } from "./script.js";
import {
  contract,
  drift,
  endpoints,
  footer,
  latency,
  runDetails,
  runStyles,
  runSwitcher,
  thresholdsTable,
  tiles,
  topBar,
  verdict,
} from "./sections.js";
import { STYLES } from "./styles.js";
import type { K6Metric, K6Summary, ReportInput, SessionMeta } from "./types.js";

export type {
  ContractFailure,
  K6Check,
  K6Metric,
  K6Summary,
  Operation,
  ReportInput,
  SessionMeta,
} from "./types.js";

/**
 * Accept both summary shapes k6 writes: handleSummary's `{ values, thresholds:
 * { expr: { ok } } }` and --summary-export's flat `{ count, rate, "p(95)", …,
 * thresholds: { expr: failed } }`, where a rate metric's rate is in `value`.
 * The CLI archives the second, so without this the report lost its numbers.
 */
export function normalizeSummary(summary: K6Summary): K6Summary {
  if (!summary?.metrics) return summary;
  const metrics: Record<string, K6Metric> = {};
  for (const [name, m] of Object.entries(summary.metrics)) {
    if (!m || typeof m !== "object" || m.values) {
      metrics[name] = m;
      continue;
    }
    const flat = m as Record<string, unknown>;
    const values: Record<string, number> = {};
    for (const [k, v] of Object.entries(flat)) if (typeof v === "number") values[k] = v;
    const isRate = "passes" in flat && "fails" in flat && typeof flat.value === "number";
    if (isRate) values.rate = flat.value as number;
    const thresholds: Record<string, { ok: boolean }> = {};
    for (const [expr, t] of Object.entries((flat.thresholds as Record<string, unknown>) ?? {}))
      thresholds[expr] = typeof t === "boolean" ? { ok: !t } : (t as { ok: boolean });
    metrics[name] = {
      type: isRate ? "rate" : undefined,
      values,
      thresholds: Object.keys(thresholds).length ? thresholds : undefined,
    };
  }
  return { ...summary, metrics };
}

/**
 * Render a self-contained HTML report. Output is deterministic: the only
 * times in it are the run's own (`meta.startedAt` / `meta.endedAt`).
 */
export function renderReport(raw: ReportInput): string {
  const k6Summaries = raw.k6Summaries
    ? Object.fromEntries(Object.entries(raw.k6Summaries).map(([k, v]) => [k, normalizeSummary(v)]))
    : undefined;
  const { meta, loadamVersion } = raw;
  const model = buildModel(meta, k6Summaries, raw.operations, raw.contractFailures);

  const dataPayload = {
    meta,
    k6Summaries: k6Summaries ?? null,
    contractFailures: raw.contractFailures ?? null,
    operations: raw.operations ?? null,
    loadamVersion,
  };

  const body = [
    verdict(model),
    runSwitcher(model),
    tiles(model),
    latency(model),
    endpoints(model),
    thresholdsTable(model),
    drift(raw.driftMarkdown),
    contract(model.contractFailures),
    `<div class="panel">${runDetails(meta)}</div>`,
    footer(meta, loadamVersion),
  ]
    .filter(Boolean)
    .join("\n");

  return [
    "<!doctype html>",
    `<html lang="en">`,
    "<head>",
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta name="generator" content="loadam ${esc(loadamVersion)}">`,
    `<meta name="color-scheme" content="light dark">`,
    `<title>${esc(reportTitle(meta))}</title>`,
    HEAD_SCRIPT,
    `<style>${STYLES}${runStyles(model)}</style>`,
    "</head>",
    "<body>",
    `<div class="report"${model.primary && model.runs.length > 1 ? ` data-active-run="${esc(model.primary.slug)}"` : ""}>`,
    topBar(),
    "<main>",
    body,
    "</main>",
    "</div>",
    `<script type="application/json" id="loadam-data">${escScript(JSON.stringify(dataPayload))}</script>`,
    BODY_SCRIPT,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function reportTitle(meta: SessionMeta): string {
  const t = meta.spec.title ?? "loadam";
  return `${t} · ${meta.command} · ${meta.id}`;
}
