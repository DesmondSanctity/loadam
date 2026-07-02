<script lang="ts">
  import { untrack } from "svelte";

  interface Tab {
    label: string;
    prompt?: string;
    cmd: string;
  }

  let { tabs, initial = 0 }: { tabs: Tab[]; initial?: number } = $props();

  let active = $state(untrack(() => initial));
  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy() {
    const t = tabs[active];
    if (!t) return;
    try {
      await navigator.clipboard.writeText(t.cmd);
      copied = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        copied = false;
      }, 1400);
    } catch {}
  }
</script>

<div class="tabs">
  <div class="tabs__bar" role="tablist">
    {#each tabs as t, i}
      <button
        class="tabs__tab"
        class:active={i === active}
        role="tab"
        aria-selected={i === active}
        onclick={() => (active = i)}
      >
        {t.label}
      </button>
    {/each}
    <button class="tabs__copy" onclick={copy} aria-label="Copy command">
      {copied ? "copied" : "copy"}
    </button>
  </div>
  <pre class="tabs__cmd"><code
      ><span class="prompt">{tabs[active]?.prompt ?? "$"}</span> {tabs[active]
        ?.cmd}</code
    ></pre>
</div>

<style>
  .tabs {
    border: 1px solid var(--border, #262626);
    border-radius: 10px;
    overflow: hidden;
    background: var(--bg-elev, #111);
    font-family: var(--font-mono, ui-monospace, monospace);
  }
  .tabs__bar {
    display: flex;
    align-items: stretch;
    background: var(--bg-elev-2, #171717);
    border-bottom: 1px solid var(--border, #262626);
  }
  .tabs__tab {
    background: transparent;
    color: var(--fg-muted, #a3a3a3);
    border: 0;
    padding: 10px 14px;
    font-family: inherit;
    font-size: 12px;
    letter-spacing: 0.04em;
    cursor: pointer;
    border-right: 1px solid var(--border, #262626);
  }
  .tabs__tab:hover {
    color: var(--fg, #f5f5f5);
  }
  .tabs__tab.active {
    color: #0a0a0a;
    background: linear-gradient(90deg, #f59e0b 0%, #ef4444 100%);
    font-weight: 600;
  }
  .tabs__copy {
    margin-left: auto;
    background: transparent;
    border: 0;
    border-left: 1px solid var(--border, #262626);
    color: var(--fg-muted, #a3a3a3);
    padding: 10px 14px;
    font-family: inherit;
    font-size: 12px;
    letter-spacing: 0.04em;
    cursor: pointer;
  }
  .tabs__copy:hover {
    color: #f59e0b;
  }
  .tabs__cmd {
    margin: 0;
    padding: 16px;
    overflow-x: auto;
    font-size: 14px;
    color: var(--fg, #f5f5f5);
    white-space: pre;
  }
  .prompt {
    color: var(--fg-dim, #737373);
    user-select: none;
  }
</style>
