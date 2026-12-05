<script lang="ts">
import { onMount } from "svelte";

// p95 per endpoint as virtual users ramp from 0 to 10,
// matching the generated load.js defaults (10 VUs, p95 < 1s). Every endpoint slows
// down a little; one slows down a lot and crosses the limit. That's the story.
interface Endpoint {
  method: string;
  path: string;
  base: number; // p95 at 1 user, ms
  peak: number; // p95 at full load, ms
  curve: number; // >1 means it degrades late and fast
}

const ENDPOINTS: Endpoint[] = [
  { method: "GET", path: "/pets", base: 28, peak: 420, curve: 1 },
  { method: "POST", path: "/pets", base: 41, peak: 610, curve: 1.1 },
  { method: "GET", path: "/pets/{id}", base: 22, peak: 300, curve: 1 },
  { method: "POST", path: "/orders", base: 46, peak: 1190, curve: 2.4 },
  { method: "GET", path: "/orders/{id}", base: 31, peak: 480, curve: 1.1 },
  { method: "DELETE", path: "/orders/{id}", base: 19, peak: 240, curve: 1 },
];

const USERS = 10;
const LIMIT = 1000; // ms
const SCALE = 1250; // ms at 100% width
const DURATION = 3400; // ms

let t = $state(0); // 0..1 progress of the ramp
let raf = 0;
let start = 0;

const users = $derived(Math.max(1, Math.round(t * USERS)));
const rows = $derived(
  ENDPOINTS.map((e) => {
    const ms = Math.round(e.base + (e.peak - e.base) * t ** e.curve);
    return { ...e, ms, over: ms > LIMIT, pct: Math.min(100, (ms / SCALE) * 100) };
  }),
);
const overCount = $derived(rows.filter((r) => r.over).length);
const done = $derived(t >= 1);

function frame(now: number) {
  if (!start) start = now;
  const p = Math.min(1, (now - start) / DURATION);
  // ease-out so the end of the ramp (where the drama is) isn't rushed
  t = 1 - (1 - p) ** 2;
  if (p < 1) raf = requestAnimationFrame(frame);
}

function play() {
  cancelAnimationFrame(raf);
  start = 0;
  t = 0;
  raf = requestAnimationFrame(frame);
}

onMount(() => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) t = 1;
  else play();
  return () => cancelAnimationFrame(raf);
});
</script>

<div class="window lc">
  <div class="window__bar">
    <span>loadam test --mode load</span>
    <span class="lc__users"><b>{users}</b> / {USERS} users</span>
  </div>

  <div class="lc__body" style="--limit:{(LIMIT / SCALE) * 100}%">
    <div class="lc__head">
      <span>Endpoint</span>
      <span class="lc__axis">p95 <span class="lc__limit-label">{LIMIT}ms limit</span></span>
      <span></span>
    </div>
    {#each rows as r}
      <div class="lc__row" class:lc__row--over={r.over}>
        <span class="lc__name"><span class="lc__method">{r.method}</span> {r.path}</span>
        <span class="lc__track">
          <span class="lc__bar" style="width:{r.pct}%"></span>
          <span class="lc__line"></span>
        </span>
        <span class="lc__ms">{r.ms}ms</span>
      </div>
    {/each}
  </div>

  <div class="lc__foot">
    {#if done}
      <span class="lc__summary">
        {#if overCount}
          <span class="lc__verdict">✗ {overCount} of {rows.length} endpoints over the limit</span>
          <span>POST /orders slows down past 9 users.</span>
        {:else}
          <span class="lc__verdict">All endpoints under {LIMIT}ms.</span>
        {/if}
      </span>
      <button type="button" class="lc__replay" onclick={play}>Run again</button>
    {:else}
      <span>Ramping up…</span>
    {/if}
  </div>
</div>

<style>
  .lc {
    display: grid;
  }
  .lc__users {
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }
  .lc__users b {
    color: var(--code-fg);
  }
  .lc__body {
    display: grid;
    gap: 10px;
    padding: 18px 18px 20px;
    font-size: 12.5px;
  }
  .lc__head,
  .lc__row {
    display: grid;
    grid-template-columns: 11.5em minmax(0, 1fr) 4.2em;
    gap: 14px;
    align-items: center;
  }
  .lc__head {
    color: var(--code-dim);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    padding-bottom: 4px;
  }
  .lc__axis {
    position: relative;
  }
  .lc__limit-label {
    position: absolute;
    left: var(--limit);
    transform: translateX(-50%);
    white-space: nowrap;
    color: var(--code-fg);
  }
  .lc__name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lc__method {
    display: inline-block;
    min-width: 3.4em;
    color: var(--code-dim);
  }
  .lc__track {
    position: relative;
    height: 16px;
    border: 1px solid var(--line-soft);
    background: var(--bg);
  }
  .lc__bar {
    display: block;
    height: 100%;
    background: var(--fg);
  }
  .lc__line {
    position: absolute;
    top: -6px;
    bottom: -6px;
    left: var(--limit);
    border-left: 2px dashed var(--fg);
  }
  .lc__ms {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .lc__row--over .lc__bar {
    background: var(--lime);
    box-shadow: inset 0 0 0 1px var(--lime-ink);
  }
  .lc__row--over .lc__name,
  .lc__row--over .lc__ms {
    color: var(--code-fg);
    font-weight: 700;
  }
  .lc__row--over .lc__ms {
    background: var(--lime);
    color: var(--lime-ink);
    padding: 0 4px;
  }
  .lc__foot {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 64px;
    padding: 0 8px 0 18px;
    border-top: 1px solid var(--line);
    font-size: 12.5px;
    color: var(--code-dim);
  }
  .lc__summary {
    display: grid;
    gap: 2px;
    padding: 10px 0;
  }
  .lc__verdict {
    color: var(--code-fg);
    font-weight: 700;
  }
  .lc__replay {
    margin-left: auto;
    height: 36px;
    padding: 0 12px;
    border: 1px solid var(--line-soft);
    background: var(--bg);
    color: var(--fg-2);
    font: 500 12px var(--font-mono);
    cursor: pointer;
    white-space: nowrap;
  }
  .lc__replay:hover {
    border-color: var(--line);
    color: var(--fg);
  }

  @media (max-width: 520px) {
    .lc__head,
    .lc__row {
      grid-template-columns: 11em minmax(0, 1fr) 3.6em;
      gap: 8px;
    }
    .lc__body {
      padding: 16px 12px;
    }
    .lc__method {
      min-width: 3.2em;
    }
  }
</style>
