<script lang="ts">
  import { onMount, onDestroy } from "svelte";

  interface Line {
    /** Text to render. Supports color classes via the `{cls}text` shorthand. */
    text: string;
    /** Delay before this line starts appearing, in ms. */
    at: number;
    /** How the line arrives: 'type' one char at a time, 'print' all at once. */
    mode?: "type" | "print";
    /** Extra pause after the line completes. */
    hold?: number;
  }

  const SCRIPT: Line[] = [
    { at: 0, mode: "type", text: "$ loadam test ./petstore.openapi.yaml", hold: 200 },
    { at: 700, mode: "print", text: "  {dim}loadam v0.2.4{/}" },
    { at: 900, mode: "print", text: "  {ok}✓{/} parsed 4 paths · 6 operations · 3 resources" },
    { at: 1250, mode: "print", text: "  {ok}✓{/} resource graph:" },
    { at: 1400, mode: "print", text: "      {brand}Pet{/}" },
    { at: 1500, mode: "print", text: "      ├── {brand}Order{/}" },
    { at: 1600, mode: "print", text: "      └── {brand}User{/} (author)" },
    { at: 1900, mode: "print", text: "  {ok}✓{/} generating k6 scripts for 6 operations…" },
    { at: 2350, mode: "print", text: "  {ok}✓{/} wrote {file}loadam-out/k6/smoke.js{/}" },
    { at: 2450, mode: "print", text: "  {ok}✓{/} wrote {file}loadam-out/k6/load.js{/}" },
    { at: 2550, mode: "print", text: "  {ok}✓{/} wrote {file}loadam-out/k6/fixtures.json{/}" },
    { at: 2800, mode: "print", text: "  {dim}running smoke…{/}" },
    { at: 3600, mode: "print", text: "  {ok}✓{/} 4/4 ops 2xx · p95 = 42ms · 0 failing thresholds" },
    { at: 3900, mode: "print", text: "  {ok}✓{/} archived session {brand}2026-07-01T12-15-00-smoke{/}" },
    { at: 4200, mode: "print", text: "" },
    { at: 4250, mode: "type", text: "$ loadam report latest --open", hold: 600 },
    { at: 5300, mode: "print", text: "  {ok}✓{/} rendered {file}report.html{/} (18 KB)" },
    { at: 5600, mode: "print", text: "  {dim}opening browser…{/}" },
  ];

  const LOOP_GAP = 2600;
  const TOTAL = SCRIPT[SCRIPT.length - 1]!.at + 1500;

  let rendered = $state<{ text: string; caret: boolean }[]>([]);
  let cycle = $state(0);
  let paused = $state(false);
  let timers: ReturnType<typeof setTimeout>[] = [];

  function schedule() {
    clearTimers();
    rendered = [];
    let carry = "";
    for (const line of SCRIPT) {
      if (line.mode === "type") {
        for (let i = 1; i <= line.text.length; i++) {
          const chunk = line.text.slice(0, i);
          const idx = rendered.length;
          timers.push(
            setTimeout(() => {
              const arr = [...rendered];
              arr[idx] = { text: chunk, caret: i < line.text.length };
              rendered = arr;
            }, line.at + i * 30),
          );
        }
      } else {
        timers.push(
          setTimeout(() => {
            rendered = [...rendered, { text: line.text, caret: false }];
          }, line.at),
        );
      }
      carry = line.text;
    }
    void carry;
    timers.push(
      setTimeout(() => {
        if (paused) return;
        cycle += 1;
        schedule();
      }, TOTAL + LOOP_GAP),
    );
  }

  function clearTimers() {
    for (const t of timers) clearTimeout(t);
    timers = [];
  }

  onMount(schedule);
  onDestroy(clearTimers);

  function tokenize(raw: string): { cls: string; text: string }[] {
    const parts: { cls: string; text: string }[] = [];
    const re = /\{(dim|ok|warn|bad|brand|file)\}(.*?)\{\/\}/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw))) {
      if (m.index > last) parts.push({ cls: "", text: raw.slice(last, m.index) });
      parts.push({ cls: m[1]!, text: m[2]! });
      last = re.lastIndex;
    }
    if (last < raw.length) parts.push({ cls: "", text: raw.slice(last) });
    return parts;
  }
</script>

<div class="window frame" role="figure" aria-label="Terminal: loadam generating and running a load test">
  <div class="window__bar">
    <span class="frame__title">~/petstore</span>
    <span class="frame__badge">{cycle === 0 ? "live" : `replay ${cycle}`}</span>
  </div>
  <div class="frame__body">
    {#each rendered as line, i (i)}
      <div class="ln">
        {#each tokenize(line.text) as part}
          <span class={part.cls}>{part.text}</span>
        {/each}
        {#if line.caret}<span class="caret"></span>{/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .frame__title {
    color: var(--code-dim);
  }
  .frame__badge {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .frame__badge::before {
    content: "";
    width: 7px;
    height: 7px;
    background: var(--lime);
    outline: 1px solid var(--fg);
    animation: pulse 1.6s steps(2, jump-none) infinite;
  }
  .frame__body {
    padding: 18px 18px 22px;
    min-height: 400px;
    font-size: 13.5px;
    line-height: 1.7;
  }
  .ln {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .caret {
    display: inline-block;
    width: 0.6em;
    height: 1.1em;
    vertical-align: -0.2em;
    margin-left: 2px;
    background: var(--lime);
    outline: 1px solid var(--fg);
    animation: pulse 900ms steps(2, jump-none) infinite;
  }
  @keyframes pulse {
    50% { opacity: 0; }
  }
  .dim { color: var(--code-dim); }
  .ok { color: var(--ok-text); font-weight: 700; }
  .warn { color: var(--warn); }
  .bad { color: var(--fail); }
  .brand { color: var(--code-key); font-weight: 700; }
  .file {
    color: var(--code-fg);
    text-decoration: underline;
    text-decoration-color: var(--lime);
    text-decoration-thickness: 2px;
    text-underline-offset: 3px;
  }
</style>
