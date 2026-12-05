import { isNum, slug } from "./format.js";
import type { ContractFailure, K6Summary, Operation, SessionMeta } from "./types.js";

/**
 * Everything the page shows, worked out once from the session so the HTML
 * functions only lay it out.
 */

export type Tone = "ok" | "warn" | "bad" | "muted";

/** Endpoint pass-rate tiers, in line with k6's usual `checks: rate>=0.95`. */
export const PASS_RATE_OK = 0.99;
export const PASS_RATE_WARN = 0.95;

export type Unit = "ms" | "pct" | "num";

export interface Threshold {
  run: string;
  metric: string;
  expr: string;
  ok: boolean;
  /** Parsed from `expr` when it has the usual `stat op number` form. */
  stat?: string;
  op?: string;
  limit?: number;
  measured?: number;
  unit: Unit;
}

export interface RunView {
  name: string;
  slug: string;
  requests?: number;
  rps?: number;
  p95?: number;
  errRate?: number;
  checks?: { passes: number; total: number };
  vus?: number;
  iterations?: number;
  /** http_req_duration stats: min, med, avg, p(90), p(95), p(99), max. */
  latency?: Record<string, number>;
  renewals?: number;
  rejected?: number;
  thresholds: Threshold[];
}

export interface EndpointRun {
  p95: number | null;
  total: number;
  buckets: Record<string, number>;
}

export interface EndpointView {
  op: Operation;
  slug: string;
  tone: Tone;
  label: string;
  rate: number | null;
  checks: Array<{ run: string; name: string; passes: number; total: number }>;
  runs: Record<string, EndpointRun>;
}

export interface Overall {
  tone: Tone;
  label: string;
}

export interface Model {
  meta: SessionMeta;
  runs: RunView[];
  /** The run the page opens on: load when there is one. */
  primary?: RunView;
  endpoints: EndpointView[];
  thresholds: Threshold[];
  overall: Overall;
  contractFailures: ContractFailure[];
}

const SENTINEL = /^(loadam_op_latency|loadam_op_status)/;

export function isSentinelThreshold(name: string): boolean {
  return SENTINEL.test(name.replace(/^[a-zA-Z0-9_-]+:\s+/, ""));
}

export function buildModel(
  meta: SessionMeta,
  k6: Record<string, K6Summary> | undefined,
  ops: Operation[] | undefined,
  contractFailures: ContractFailure[] | undefined,
): Model {
  const runs = Object.entries(k6 ?? {}).map(([name, s]) => runView(name, s));
  const primary = runs.find((r) => r.name === "load") ?? runs[0];
  const endpoints = endpointViews(ops ?? [], k6 ?? {});
  // The summaries hold the truth about thresholds; meta only has strings,
  // and sessions written before 0.4 recorded every threshold as failed.
  const fromRuns = runs.flatMap((r) => r.thresholds);
  const thresholds = fromRuns.length > 0 ? fromRuns : thresholdsFromMeta(meta);
  const overall = computeOverall(meta, runs, endpoints, thresholds, contractFailures ?? []);
  return {
    meta,
    runs,
    primary,
    endpoints,
    thresholds,
    overall,
    contractFailures: contractFailures ?? [],
  };
}

function runView(name: string, s: K6Summary): RunView {
  const m = s.metrics ?? {};
  const v = (k: string) => m[k]?.values ?? {};
  const checks = Object.values(s.root_group?.checks ?? {});
  let passes = 0;
  let total = 0;
  for (const c of checks) {
    passes += c.passes;
    total += c.passes + c.fails;
  }
  const checkMetric = v("checks");
  const fromMetric =
    isNum(checkMetric.passes) && isNum(checkMetric.fails)
      ? { passes: checkMetric.passes, total: checkMetric.passes + checkMetric.fails }
      : undefined;
  const thresholds: Threshold[] = [];
  for (const [metric, mm] of Object.entries(m)) {
    if (SENTINEL.test(metric) || !mm?.thresholds) continue;
    for (const [expr, t] of Object.entries(mm.thresholds)) {
      thresholds.push(parseThreshold(name, metric, expr, t.ok, mm.values, mm.type));
    }
  }
  const latency = m.http_req_duration?.values;
  return {
    name,
    slug: slug(name),
    requests: v("http_reqs").count,
    rps: v("http_reqs").rate,
    p95: latency?.["p(95)"],
    errRate: v("http_req_failed").rate,
    checks: total > 0 ? { passes, total } : fromMetric,
    vus: v("vus_max").max ?? v("vus_max").value,
    iterations: v("iterations").count,
    latency: latency && Object.keys(latency).length > 0 ? latency : undefined,
    renewals: v("loadam_auth_refreshes").count,
    rejected: v("loadam_auth_rejected").count,
    thresholds,
  };
}

const EXPR = /^\s*([a-z]+(?:\(\d+(?:\.\d+)?\))?)\s*(<=|>=|==|!=|<|>)\s*(-?\d+(?:\.\d+)?)\s*$/i;

export function unitFor(metric: string, stat: string | undefined, type?: string): Unit {
  if (stat === "rate" || type === "rate" || metric === "http_req_failed" || metric === "checks")
    return "pct";
  if (stat === "count") return "num";
  if (/duration|latency|waiting|blocked|connecting|sending|receiving/.test(metric)) return "ms";
  return "num";
}

function parseThreshold(
  run: string,
  metric: string,
  expr: string,
  ok: boolean,
  values: Record<string, number> | undefined,
  type: string | undefined,
): Threshold {
  const match = EXPR.exec(expr);
  if (!match) return { run, metric, expr, ok, unit: unitFor(metric, undefined, type) };
  const [, stat = "", op, limit] = match;
  const measured = values?.[stat] ?? (stat === "value" ? values?.rate : undefined);
  return {
    run,
    metric,
    expr,
    ok,
    stat,
    op,
    limit: Number(limit),
    measured: isNum(measured) ? measured : undefined,
    unit: unitFor(metric, stat, type),
  };
}

function thresholdsFromMeta(meta: SessionMeta): Threshold[] {
  const out: Threshold[] = [];
  const add = (line: string, ok: boolean) => {
    if (isSentinelThreshold(line)) return;
    const parts = line.split(/:\s+/);
    const [run, metric, expr] =
      parts.length >= 3
        ? [parts[0] ?? "", parts[1] ?? "", parts.slice(2).join(": ")]
        : parts.length === 2
          ? ["", parts[0] ?? "", parts[1] ?? ""]
          : ["", line, ""];
    out.push(parseThreshold(run, metric, expr, ok, undefined, undefined));
  };
  for (const t of meta.thresholds?.failed ?? []) add(t, false);
  for (const t of meta.thresholds?.passed ?? []) add(t, true);
  return out;
}

function endpointViews(ops: Operation[], k6: Record<string, K6Summary>): EndpointView[] {
  return ops.map((op) => {
    const checks: EndpointView["checks"] = [];
    const runs: Record<string, EndpointRun> = {};
    for (const [run, s] of Object.entries(k6)) {
      for (const c of Object.values(s.root_group?.checks ?? {})) {
        if (c.name.split(/\s+/)[0] === op.id)
          checks.push({ run, name: c.name, passes: c.passes, total: c.passes + c.fails });
      }
      runs[run] = opRunMetrics(op.id, s);
    }
    let passes = 0;
    let total = 0;
    for (const c of checks) {
      passes += c.passes;
      total += c.total;
    }
    const rate = total > 0 ? passes / total : null;
    const [tone, label] = tierFor(rate);
    return { op, slug: slug(`ep-${op.id}`), tone, label, rate, checks, runs };
  });
}

export function tierFor(rate: number | null): [Tone, string] {
  if (rate === null) return ["muted", "not run"];
  if (rate >= PASS_RATE_OK) return ["ok", "passed"];
  if (rate >= PASS_RATE_WARN) return ["warn", "flaky"];
  return ["bad", "failed"];
}

/**
 * Per-operation numbers come from the `loadam_op_latency{name:<op>}` and
 * `loadam_op_status{name:<op>,bucket:Nxx}` sub-metrics, which the generated
 * rig forces into the summary with always-true thresholds.
 */
function opRunMetrics(opId: string, s: K6Summary): EndpointRun {
  const metrics = s.metrics ?? {};
  let p95: number | null = null;
  const buckets: Record<string, number> = {};
  let total = 0;
  for (const [k, m] of Object.entries(metrics)) {
    if (!k.includes(`name:${opId}`)) continue;
    const tags = k.slice(k.indexOf("{") + 1, -1).split(",");
    if (!tags.includes(`name:${opId}`)) continue;
    if (k.startsWith("loadam_op_latency{")) {
      const v = m.values?.["p(95)"];
      if (isNum(v)) p95 = v;
    } else if (k.startsWith("loadam_op_status{")) {
      const bucket = /bucket:([0-9]xx)/.exec(k)?.[1];
      const count = m.values?.count;
      if (bucket && isNum(count) && count > 0) {
        buckets[bucket] = count;
        total += count;
      }
    }
  }
  return { p95, total, buckets };
}

function computeOverall(
  meta: SessionMeta,
  runs: RunView[],
  endpoints: EndpointView[],
  thresholds: Threshold[],
  contractFailures: ContractFailure[],
): Overall {
  const failedThreshold = thresholds.some((t) => !t.ok);
  const exitBad = isNum(meta.exitCode) && meta.exitCode !== 0;
  const summary = meta.summary ?? {};

  if (meta.command === "diff") {
    if (Number(summary.error) > 0 || exitBad) return { tone: "bad", label: "drift found" };
    if (Number(summary.warning) > 0) return { tone: "warn", label: "warnings" };
    return { tone: "ok", label: "no drift" };
  }
  if (meta.command === "contract") {
    if (contractFailures.length > 0 || Number(summary.failed) > 0 || exitBad)
      return { tone: "bad", label: "failed" };
    if (!isNum(summary.tests)) return { tone: "muted", label: "not run" };
    return { tone: "ok", label: "passed" };
  }

  if (summary.authPreflight === "failed") return { tone: "bad", label: "auth failed" };
  const ran = endpoints.filter((e) => e.tone !== "muted");
  if (failedThreshold || ran.some((e) => e.tone === "bad")) return { tone: "bad", label: "failed" };
  if (ran.some((e) => e.tone === "warn")) return { tone: "warn", label: "flaky" };
  if (ran.length > 0) return { tone: "ok", label: "passed" };

  // No per-endpoint data: fall back to the runs' overall check rate.
  let passes = 0;
  let total = 0;
  for (const r of runs) {
    passes += r.checks?.passes ?? 0;
    total += r.checks?.total ?? 0;
  }
  if (total > 0) {
    const [tone, label] = tierFor(passes / total);
    return { tone, label };
  }
  if (exitBad) return { tone: "bad", label: "failed" };
  if (runs.length === 0 && meta.command === "test" && !meta.thresholds)
    return { tone: "muted", label: "not run" };
  return { tone: "ok", label: "passed" };
}
