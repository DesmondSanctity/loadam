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
    <span class="dim">Sample data. Real reports come from <code>loadam report</code>.</span>
  </div>
</div>

<style>
  .report {
    background: var(--bg);
    color: var(--fg);
    padding: 24px;
    font-family: var(--font-sans);
  }
  .report__head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 20px;
  }
  .report__eyebrow {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-3);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    margin-bottom: 6px;
  }
  .report__title {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.03em;
  }
  .report__chip {
    background: var(--warn);
    color: #000;
    border: 1px solid #000;
    font-weight: 700;
    font-size: 12px;
    padding: 5px 10px;
    font-family: var(--font-mono);
    white-space: nowrap;
  }
  .report__filters {
    display: flex;
    gap: 0;
    margin-bottom: 16px;
    flex-wrap: wrap;
    border: 1px solid var(--line);
    width: fit-content;
  }
  .chip {
    background: var(--bg);
    border: 0;
    border-right: 1px solid var(--line);
    color: var(--fg-2);
    padding: 7px 14px;
    font-size: 12px;
    font-family: var(--font-mono);
    cursor: pointer;
    text-transform: capitalize;
  }
  .chip:last-child { border-right: 0; }
  .chip:hover { color: var(--fg); background: var(--bg-2); }
  .chip.active {
    background: var(--lime);
    color: var(--lime-ink);
    font-weight: 700;
  }
  .chip__n { opacity: 0.6; margin-left: 4px; }
  .report__list {
    list-style: none;
    padding: 0;
    margin: 0;
    border-top: 1px solid var(--line-soft);
  }
  .row {
    display: grid;
    grid-template-columns: 10px 60px 1fr auto 140px;
    align-items: center;
    gap: 14px;
    padding: 11px 4px;
    border-bottom: 1px solid var(--line-soft);
    font-size: 13px;
    font-family: var(--font-mono);
  }
  .row:hover { background: var(--bg-2); }
  .dot {
    width: 9px;
    height: 9px;
    background: var(--bg-3);
    outline: 1px solid var(--line);
  }
  .row[data-state="ok"] .dot { background: var(--ok); }
  .row[data-state="warn"] .dot { background: var(--warn); }
  .row[data-state="bad"] .dot { background: var(--fail); }
  .method {
    font-weight: 700;
    font-size: 11px;
    letter-spacing: 0.04em;
    color: var(--fg-2);
  }
  .path { color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .p95 { color: var(--fg-2); text-align: right; }
  .row[data-state="bad"] .p95 { color: var(--fail); font-weight: 700; }
  .bars {
    display: flex;
    height: 10px;
    border: 1px solid var(--line);
    background: var(--bg-2);
  }
  .bar { display: block; height: 100%; }
  .b2 { background: var(--ok); }
  .b4 { background: var(--warn); }
  .b5 { background: var(--fail); }
  .dim { color: var(--fg-3); }
  .report__foot {
    margin-top: 16px;
    font-size: 12px;
  }
  .report__foot code {
    font-family: var(--font-mono);
    color: var(--fg);
  }
  @media (max-width: 640px) {
    .row { grid-template-columns: 10px 52px 1fr auto; }
    .bars { display: none; }
  }
</style>
