<script lang="ts">
  type State = "ok" | "warn" | "bad" | "muted";

  interface Op {
    method: "GET" | "POST" | "PUT" | "DELETE";
    path: string;
    state: State;
    p95: number | null;
    dist: { c2: number; c4: number; c5: number };
  }

  const OPS: Op[] = [
    { method: "GET", path: "/pets", state: "ok", p95: 42, dist: { c2: 100, c4: 0, c5: 0 } },
    { method: "POST", path: "/pets", state: "ok", p95: 58, dist: { c2: 100, c4: 0, c5: 0 } },
    { method: "GET", path: "/pets/{id}", state: "warn", p95: 191, dist: { c2: 96, c4: 4, c5: 0 } },
    { method: "PUT", path: "/pets/{id}", state: "warn", p95: 232, dist: { c2: 93, c4: 7, c5: 0 } },
    { method: "DELETE", path: "/pets/{id}", state: "bad", p95: 812, dist: { c2: 60, c4: 12, c5: 28 } },
    { method: "GET", path: "/orders", state: "ok", p95: 71, dist: { c2: 100, c4: 0, c5: 0 } },
    { method: "POST", path: "/orders", state: "ok", p95: 94, dist: { c2: 99, c4: 1, c5: 0 } },
    { method: "GET", path: "/orders/{id}", state: "ok", p95: 63, dist: { c2: 100, c4: 0, c5: 0 } },
    { method: "GET", path: "/users/me", state: "muted", p95: null, dist: { c2: 0, c4: 0, c5: 0 } },
  ];

  let filter = $state<"all" | "failed" | "flaky" | "passed">("all");

  const shown = $derived(
    OPS.filter((op) => {
      if (filter === "all") return true;
      if (filter === "failed") return op.state === "bad";
      if (filter === "flaky") return op.state === "warn";
      if (filter === "passed") return op.state === "ok";
      return true;
    }),
  );

  const counts = $derived({
    all: OPS.length,
    passed: OPS.filter((o) => o.state === "ok").length,
    flaky: OPS.filter((o) => o.state === "warn").length,
    failed: OPS.filter((o) => o.state === "bad").length,
  });
</script>

<div class="report" role="figure" aria-label="Miniature loadam HTML report">
  <div class="report__head">
    <div>
      <div class="report__eyebrow">loadam report · petstore</div>
      <div class="report__title">Load run · 500 vu · 2m</div>
    </div>
    <span class="report__chip">flaky · 96.2%</span>
  </div>

  <div class="report__filters" role="tablist">
    {#each [["all", counts.all], ["failed", counts.failed], ["flaky", counts.flaky], ["passed", counts.passed]] as [k, n]}
      <button
        class="chip"
        class:active={filter === k}
        onclick={() => (filter = k as typeof filter)}
      >
        {k} <span class="chip__n">{n}</span>
      </button>
    {/each}
  </div>

  <ul class="report__list">
    {#each shown as op}
      <li class="row" data-state={op.state}>
        <span class="dot"></span>
        <span class="method m-{op.method.toLowerCase()}">{op.method}</span>
        <span class="path">{op.path}</span>
        <span class="p95">
          {#if op.p95 === null}<span class="dim">-</span>{:else}{op.p95}ms{/if}
        </span>
        <span class="bars" aria-hidden="true">
          {#if op.dist.c2 > 0}<span class="bar b2" style="flex:{op.dist.c2}"></span>{/if}
          {#if op.dist.c4 > 0}<span class="bar b4" style="flex:{op.dist.c4}"></span>{/if}
          {#if op.dist.c5 > 0}<span class="bar b5" style="flex:{op.dist.c5}"></span>{/if}
        </span>
      </li>
    {/each}
  </ul>

  <div class="report__foot">
    <span class="dim">Fake data - real reports come from <code>loadam report</code>.</span>
  </div>
</div>

<style>
  .report {
    background: #0f0f0f;
    border: 1px solid #262626;
    border-radius: 12px;
    padding: 18px;
    font-family: var(--font-sans, system-ui, sans-serif);
    color: #f5f5f5;
  }
  .report__head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 16px;
  }
  .report__eyebrow {
    font-family: var(--font-mono, monospace);
    font-size: 11px;
    color: #737373;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    margin-bottom: 4px;
  }
  .report__title {
    font-size: 16px;
    font-weight: 600;
  }
  .report__chip {
    background: linear-gradient(90deg, #f59e0b, #ef4444);
    color: #0a0a0a;
    font-weight: 600;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 999px;
    font-family: var(--font-mono, monospace);
  }
  .report__filters {
    display: flex;
    gap: 8px;
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .chip {
    background: #171717;
    border: 1px solid #262626;
    color: #a3a3a3;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-family: var(--font-mono, monospace);
    cursor: pointer;
    text-transform: capitalize;
  }
  .chip:hover {
    color: #f5f5f5;
  }
  .chip.active {
    color: #0a0a0a;
    background: linear-gradient(90deg, #f59e0b, #ef4444);
    border-color: transparent;
    font-weight: 600;
  }
  .chip__n {
    opacity: 0.7;
    margin-left: 4px;
  }
  .report__list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .row {
    display: grid;
    grid-template-columns: 10px 56px 1fr auto 120px;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    background: #131313;
    border: 1px solid transparent;
    border-radius: 6px;
    font-size: 13px;
    font-family: var(--font-mono, monospace);
  }
  .row:hover {
    border-color: #262626;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #404040;
  }
  .row[data-state="ok"] .dot { background: #22c55e; }
  .row[data-state="warn"] .dot { background: #f59e0b; }
  .row[data-state="bad"] .dot { background: #ef4444; }
  .method {
    font-weight: 600;
    font-size: 11px;
    letter-spacing: 0.04em;
  }
  .m-get { color: #60a5fa; }
  .m-post { color: #22c55e; }
  .m-put { color: #f59e0b; }
  .m-delete { color: #ef4444; }
  .path {
    color: #f5f5f5;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .p95 {
    color: #a3a3a3;
    font-variant-numeric: tabular-nums;
  }
  .bars {
    display: flex;
    height: 6px;
    border-radius: 3px;
    overflow: hidden;
    background: #262626;
  }
  .bar { display: block; }
  .b2 { background: #22c55e; }
  .b4 { background: #f59e0b; }
  .b5 { background: #ef4444; }
  .report__foot {
    margin-top: 14px;
    text-align: center;
    font-size: 12px;
  }
  .dim {
    color: #737373;
  }
  .dim code {
    color: #a3a3a3;
    background: #171717;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 11.5px;
  }
</style>
