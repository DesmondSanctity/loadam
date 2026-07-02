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
    { at: 3900, mode: "print", text: "  {ok}✓{/} archived session {brand}20260701-abc12{/}" },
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

<div class="frame" role="figure" aria-label="loadam compiling an OpenAPI spec">
  <div class="frame__bar">
    <span class="dot dot--r"></span>
    <span class="dot dot--y"></span>
    <span class="dot dot--g"></span>
    <span class="frame__title">~/petstore · loadam</span>
    <span class="frame__badge">{cycle === 0 ? "live" : `replay ${cycle}`}</span>
  </div>
  <div class="frame__body">
    {#each rendered as line, i (i)}
      <div class="ln">
        {#each tokenize(line.text) as part}
          <span class={part.cls}>{part.text}</span>
        {/each}
        {#if line.caret}<span class="caret">▍</span>{/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .frame {
    border: 1px solid var(--border, #262626);
    border-radius: 10px;
    overflow: hidden;
    background: #0d0d0d;
    font-family: var(--font-mono, ui-monospace, monospace);
    box-shadow: 0 30px 80px -30px rgba(0, 0, 0, 0.8),
      0 0 0 1px rgba(245, 158, 11, 0.08);
  }
  .frame__bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    background: #141414;
    border-bottom: 1px solid var(--border, #262626);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    display: inline-block;
  }
  .dot--r { background: #ef4444; }
  .dot--y { background: #f59e0b; }
  .dot--g { background: #22c55e; }
  .frame__title {
    margin-left: 8px;
    color: #737373;
    font-size: 12px;
  }
  .frame__badge {
    margin-left: auto;
    color: #737373;
    font-size: 10.5px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    padding: 2px 8px;
    border: 1px solid #262626;
    border-radius: 999px;
  }
  .frame__body {
    padding: 18px 18px 22px;
    min-height: 360px;
    font-size: 13.5px;
    line-height: 1.65;
    color: #d4d4d4;
  }
  .ln {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .caret {
    display: inline-block;
    margin-left: 1px;
    color: #f59e0b;
    animation: blink 900ms steps(2, jump-none) infinite;
  }
  @keyframes blink {
    50% { opacity: 0; }
  }
  .dim { color: #737373; }
  .ok { color: #22c55e; }
  .warn { color: #f59e0b; }
  .bad { color: #ef4444; }
  .brand {
    background: linear-gradient(90deg, #f59e0b, #ef4444);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    font-weight: 600;
  }
  .file {
    color: #60a5fa;
    text-decoration: underline;
    text-decoration-color: rgba(96, 165, 250, 0.35);
    text-underline-offset: 3px;
  }
</style>
