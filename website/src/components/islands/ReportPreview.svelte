<script lang="ts">
type State = "ok" | "warn" | "bad" | "muted";

interface Op {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  state: State;
  rate: string;
  p95: number | null;
  dist: { c2: number; c4: number; c5: number };
}

const OPS: Op[] = [
  {
    method: "DELETE",
    path: "/pets/{id}",
    state: "bad",
    rate: "60%",
    p95: 812,
    dist: { c2: 60, c4: 12, c5: 28 },
  },
  {
    method: "GET",
    path: "/pets/{id}",
    state: "warn",
    rate: "96.4%",
    p95: 191,
    dist: { c2: 96, c4: 4, c5: 0 },
  },
  {
    method: "PUT",
    path: "/pets/{id}",
    state: "warn",
    rate: "95.2%",
    p95: 232,
    dist: { c2: 93, c4: 7, c5: 0 },
  },
  {
    method: "GET",
    path: "/pets",
    state: "ok",
    rate: "100%",
    p95: 42,
    dist: { c2: 100, c4: 0, c5: 0 },
  },
  {
    method: "POST",
    path: "/pets",
    state: "ok",
    rate: "100%",
    p95: 58,
    dist: { c2: 100, c4: 0, c5: 0 },
  },
  {
    method: "GET",
    path: "/orders",
    state: "ok",
    rate: "100%",
    p95: 71,
    dist: { c2: 100, c4: 0, c5: 0 },
  },
  {
    method: "POST",
    path: "/orders",
    state: "ok",
    rate: "99.6%",
    p95: 94,
    dist: { c2: 99, c4: 1, c5: 0 },
  },
  {
    method: "GET",
    path: "/orders/{id}",
    state: "ok",
    rate: "100%",
    p95: 63,
    dist: { c2: 100, c4: 0, c5: 0 },
  },
  {
    method: "POST",
    path: "/auth/login",
    state: "muted",
    rate: "",
    p95: null,
    dist: { c2: 0, c4: 0, c5: 0 },
  },
];

const LABEL: Record<State, string> = {
  ok: "passed",
  warn: "flaky",
  bad: "failed",
  muted: "not run",
};
const MAX = Math.max(...OPS.map((o) => o.p95 ?? 0));

let filter = $state<"all" | State>("all");
let sort = $state<"result" | "p95">("result");

const shown = $derived(
  OPS.filter((op) => filter === "all" || op.state === filter).toSorted((a, b) =>
    sort === "p95" ? (b.p95 ?? -1) - (a.p95 ?? -1) : 0,
  ),
);

const count = (s: State) => OPS.filter((o) => o.state === s).length;
const FILTERS: Array<["all" | State, string, number]> = [
  ["all", "All", OPS.length],
  ["bad", "Failed", count("bad")],
  ["warn", "Flaky", count("warn")],
  ["ok", "Passed", count("ok")],
];
</script>

<div class="report" role="figure" aria-label="Miniature loadam HTML report">
  <div class="report__eyebrow">Load test against <code>https://staging.petstore.dev</code></div>
  <div class="report__title">Swagger Petstore</div>
  <div class="report__verdict">
    <span class="status">Failed</span>
    <span class="report__sentence">1 failed and 2 flaky of 8 endpoints. 182,400 requests at 1,520/s, p95 191 ms, 2.84% failed.</span>
  </div>

  <div class="tiles">
    <div class="tile"><span>Requests</span><b>182,400</b></div>
    <div class="tile"><span>Throughput</span><b>1,520/s</b></div>
    <div class="tile"><span>p95 latency</span><b>191 ms</b><small>within limit: p95 &lt; 500 ms</small></div>
    <div class="tile tile--bad"><span>Failed requests</span><b>2.84%</b><small>over limit: &lt; 1%</small></div>
  </div>

  <div class="report__tools">
    <div class="report__filters" role="group" aria-label="Show">
      {#each FILTERS as [k, label, n]}
        <button class="chip" class:active={filter === k} onclick={() => (filter = k)}>
          {label} <span class="chip__n">{n}</span>
        </button>
      {/each}
    </div>
    <button class="sort" onclick={() => (sort = sort === "p95" ? "result" : "p95")}>
      Sort: {sort === "p95" ? "slowest" : "result"}
    </button>
  </div>

  <ul class="report__list">
    {#each shown as op (op.method + op.path)}
      <li class="row">
        <span class="method">{op.method}</span>
        <span class="path">{op.path}</span>
        <span class="res"><span class="pill pill--{op.state}">{LABEL[op.state]}</span><span class="rate">{op.rate}</span></span>
        <span class="p95" class:hot={op.p95 === MAX}>
          {#if op.p95 === null}<span class="dim">-</span>{:else}
            <span class="p95__v">{op.p95} ms</span>
            <span class="p95__track"><i style="width:{(op.p95 / MAX) * 100}%"></i></span>
          {/if}
        </span>
        <span class="codes" aria-hidden="true">
          {#if op.dist.c2 > 0}<i class="b2" style="flex-grow:{op.dist.c2}"></i>{/if}
          {#if op.dist.c4 > 0}<i class="b4" style="flex-grow:{op.dist.c4}"></i>{/if}
          {#if op.dist.c5 > 0}<i class="b5" style="flex-grow:{op.dist.c5}"></i>{/if}
        </span>
      </li>
    {/each}
  </ul>

  <div class="report__foot">
    <span class="dim">Sample data. Real reports come from <code>loadam report</code>.</span>
  </div>
</div>

<style>
  .report {
    background: var(--bg);
    color: var(--fg);
    padding: 28px 24px 20px;
    font-family: var(--font-sans);
  }
  .report__eyebrow {
    font-size: 12px;
    color: var(--fg-2);
    margin-bottom: 6px;
  }
  .report__eyebrow code {
    font-family: var(--font-mono);
    color: var(--fg);
  }
  .report__title {
    font-size: 26px;
    font-weight: 750;
    letter-spacing: -0.025em;
  }
  .report__verdict {
    display: flex;
    gap: 14px;
    align-items: flex-start;
    margin-top: 14px;
  }
  .status {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    background: var(--fail);
    color: #0a0a0a;
    font-weight: 750;
    font-size: 13px;
    padding: 5px 11px;
  }
  .status::before {
    content: "";
    width: 7px;
    height: 7px;
    background: currentColor;
  }
  .report__sentence {
    color: var(--fg-2);
    font-size: 14px;
    line-height: 1.5;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 1px;
    background: var(--line-soft);
    border: 1px solid var(--line-soft);
    margin: 22px 0 20px;
  }
  .tile {
    background: var(--bg);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tile span {
    font-size: 12px;
    color: var(--fg-2);
  }
  .tile b {
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
  }
  .tile small {
    font-size: 11px;
    color: var(--fg-3);
  }
  .tile--bad {
    box-shadow: inset 0 3px 0 var(--fail);
  }
  .tile--bad small {
    color: var(--fg);
  }
  .report__tools {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .report__filters {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .chip,
  .sort {
    background: var(--bg);
    border: 1px solid var(--line-soft);
    color: var(--fg);
    padding: 4px 10px;
    font-size: 12px;
    font-family: var(--font-sans);
    cursor: pointer;
  }
  .chip:hover,
  .sort:hover {
    border-color: var(--fg);
  }
  .chip.active {
    background: var(--fg);
    color: var(--bg);
    border-color: var(--fg);
  }
  .chip__n {
    opacity: 0.6;
    margin-left: 2px;
  }
  .report__list {
    list-style: none;
    padding: 0;
    margin: 0;
    border-top: 1px solid var(--line);
  }
  .row {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr) 130px 170px 100px;
    align-items: center;
    gap: 12px;
    padding: 10px 4px;
    border-bottom: 1px solid var(--line-soft);
    font-size: 13px;
  }
  .row:hover {
    background: var(--bg-2);
  }
  .method {
    font-family: var(--font-mono);
    font-weight: 700;
    font-size: 11px;
  }
  .path {
    font-family: var(--font-mono);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pill {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    padding: 2px 7px;
    color: #0a0a0a;
  }
  .pill--ok { background: var(--lime); }
  .pill--warn { background: var(--warn); }
  .pill--bad { background: var(--fail); }
  .pill--muted { background: var(--bg-3); color: var(--fg-2); }
  .rate {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--fg-2);
    margin-left: 8px;
  }
  .p95 {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .p95__v {
    font-family: var(--font-mono);
    font-size: 12px;
    width: 52px;
    text-align: right;
    flex: none;
  }
  .p95__track {
    flex: 1;
    height: 9px;
    border: 1px solid var(--line-soft);
  }
  .p95__track i {
    display: block;
    height: 100%;
    background: var(--fg);
  }
  .p95.hot .p95__track i {
    background: var(--lime);
    box-shadow: inset 0 0 0 1px #0a0a0a;
  }
  .p95.hot .p95__v {
    font-weight: 700;
  }
  .codes {
    display: flex;
    gap: 2px;
    height: 9px;
  }
  .codes i {
    display: block;
    flex-basis: 0;
    min-width: 3px;
  }
  .b2 { background: var(--fg-2); }
  .b4 { background: var(--warn); }
  .b5 { background: var(--fail); }
  .dim { color: var(--fg-3); }
  .report__foot {
    margin-top: 14px;
    font-size: 12px;
  }
  .report__foot code {
    font-family: var(--font-mono);
    color: var(--fg);
  }
  @media (max-width: 720px) {
    .report__verdict { flex-direction: column; gap: 8px; }
    .tiles { grid-template-columns: repeat(2, 1fr); }
    .row { grid-template-columns: 52px minmax(0, 1fr) auto; }
    .p95, .codes { display: none; }
  }
</style>
