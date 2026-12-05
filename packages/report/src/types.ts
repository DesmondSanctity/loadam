export interface ReportInput {
  meta: SessionMeta;
  /** Optional k6 summary JSON content (parsed). Key by display label, e.g. "smoke", "load". */
  k6Summaries?: Record<string, K6Summary>;
  /** Optional drift report markdown (as written by `loadam diff`). */
  driftMarkdown?: string;
  /** Optional contract findings. */
  contractFailures?: ContractFailure[];
  /** Optional list of operations from ir.json — drives the endpoints table. */
  operations?: Operation[];
  /** Loadam version for the footer. */
  loadamVersion: string;
}

export interface Operation {
  id: string;
  method: string;
  path: string;
  summary?: string;
  tags?: string[];
}

export interface SessionMeta {
  schemaVersion: number;
  id: string;
  command: "test" | "contract" | "diff";
  flags: Record<string, string | number | boolean | null>;
  spec: { path: string; sha256: string; title?: string; version?: string };
  irDigest: string;
  target: string | null;
  envVars: string[];
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  exitCode?: number;
  thresholds?: { passed: string[]; failed: string[] };
  summary?: Record<string, number | string>;
  artefacts: string[];
}

export interface K6Summary {
  // k6 emits a deeply nested summary; we only read the bits we surface.
  metrics?: Record<string, K6Metric>;
  root_group?: { groups?: unknown; checks?: Record<string, K6Check> };
}

export interface K6Check {
  name: string;
  path?: string;
  passes: number;
  fails: number;
}

export interface K6Metric {
  type?: string;
  contains?: string;
  values?: Record<string, number>;
  thresholds?: Record<string, { ok: boolean }>;
}

export interface ContractFailure {
  test: string;
  message?: string;
}
