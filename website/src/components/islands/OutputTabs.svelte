<script lang="ts">
interface Output {
  key: string;
  tab: string;
  tool: string;
  title: string;
  body: string;
  points: string[];
  cmd: string;
  file: string;
  code: string;
  href: string;
}

const d = (s: string) => `<span class="t-dim">${s}</span>`;
const k = (s: string) => `<span class="t-key">${s}</span>`;
const st = (s: string) => `<span class="t-str">${s}</span>`;
const bad = (s: string) => `<span class="t-fail">${s}</span>`;
const warn = (s: string) => `<span class="t-warn">${s}</span>`;

const OUTPUTS: Output[] = [
  {
    key: "load",
    tab: "Load tests",
    tool: "k6",
    title: "See which endpoint slows down first.",
    body: "loadam writes a k6 script that calls your endpoints in a realistic order and measures each one on its own.",
    points: [
      "Creates the data each request needs, like a pet before an order for that pet",
      "p95 and status codes for every endpoint, not one blended number",
      "Smoke and load profiles with thresholds you can tune",
    ],
    cmd: "loadam test ./openapi.yaml",
    file: "loadam-out/k6/flow.js",
    href: "/docs/commands/test",
    code: [
      `${d("// Requests run in dependency order.")}`,
      `${k("export default function")} () {`,
      `  ${k("const")} pet   = create(fixtures.pet);`,
      `  ${k("const")} order = create(fixtures.order(pet.id));`,
      "  read(order.id);",
      "  del(order.id);",
      "}",
      "",
      `${d("// $ loadam test ./openapi.yaml --mode load")}`,
      `${d("// ")}${st("✓")} p95 42ms · 0 failing thresholds`,
    ].join("\n"),
  },
  {
    key: "contract",
    tab: "Contract tests",
    tool: "Schemathesis",
    title: "Find the inputs your API doesn't handle.",
    body: "loadam sets up a pytest project that sends generated requests to every endpoint and checks each response against your spec. Add --run and loadam runs it and saves the results.",
    points: [
      "Valid and edge-case inputs for every endpoint (25 each by default, more with --examples)",
      "Creates, reads, updates and deletes with real IDs, so it catches data that's still there after a delete",
      "Checks status codes, response schemas, and that auth is actually enforced",
    ],
    cmd: "loadam contract ./openapi.yaml --run",
    file: "loadam-out/contract/test_contract.py",
    href: "/docs/commands/contract",
    code: [
      `${d("@schema.parametrize()")}`,
      `${d("@settings(max_examples=25, derandomize=True)")}`,
      `${k("def")} test_contract(case):`,
      "    case.call_and_validate()",
      "",
      `${d("# $ loadam contract ./openapi.yaml --run")}`,
      `${d("# ")}${st("24 passed")}${d(" · ")}${bad("1 failed")}`,
      `${d("# ")}${bad("✗")}${d(" ST301 Deleted resource still available")}`,
    ].join("\n"),
  },
  {
    key: "mcp",
    tab: "MCP server",
    tool: "MCP",
    title: "Let AI agents use your API safely.",
    body: "loadam turns each endpoint into a tool that Claude, Cursor, or any MCP client can call. It's read-only unless you say otherwise.",
    points: [
      "GET endpoints only by default. Add --writes to allow changes",
      "Credentials come from environment variables, not the code",
      "One server, over stdio or HTTP",
    ],
    cmd: "loadam mcp ./openapi.yaml",
    file: "loadam-out/mcp/tools.js",
    href: "/docs/commands/mcp",
    code: [
      `${k("export const")} TOOLS = [`,
      "  {",
      `    name: ${st('"listPets"')},`,
      `    description: ${st('"List all pets (GET /pets)"')},`,
      `    inputSchema: { type: ${st('"object"')}, properties: { limit: { type: ${st('"integer"')} } } },`,
      `    operation: { method: ${st('"GET"')}, path: ${st('"/pets"')} },`,
      "  },",
      "];",
    ].join("\n"),
  },
  {
    key: "drift",
    tab: "Drift check",
    tool: "diff",
    title: "Catch where your API and your docs disagree.",
    body: "loadam calls your live API and compares what comes back with what the spec promises. You get a short Markdown report of every mismatch.",
    points: [
      "Flags undocumented status codes, wrong content types, and schema mismatches",
      "Safe by default: only read requests unless you pass --mutating",
      "Use --fail-on to make CI fail on errors",
    ],
    cmd: "loadam diff ./openapi.yaml --target $URL",
    file: "drift.md",
    href: "/docs/commands/diff",
    code: [
      `${k("# Drift report: Petstore")}`,
      "",
      `- Target: ${st("https://staging.example.com")}`,
      "- Checked: 9 operations",
      "",
      `${k("### GET /pets/{id}")} ${d("·")} ${bad("error")}`,
      "Got 500 but the spec declares only 200, 404.",
      "",
      `${k("### GET /orders")} ${d("·")} ${warn("warning")}`,
      "Response content-type text/html not declared",
      "(spec declares application/json).",
    ].join("\n"),
  },
];

let active = $state(0);
const current = $derived(OUTPUTS[active]!);

function onKey(e: KeyboardEvent) {
  if (e.key === "ArrowRight") active = (active + 1) % OUTPUTS.length;
  else if (e.key === "ArrowLeft") active = (active - 1 + OUTPUTS.length) % OUTPUTS.length;
  else return;
  e.preventDefault();
  (document.getElementById(`out-tab-${active}`) as HTMLElement | null)?.focus();
}
</script>

<div class="outs">
  <div class="outs__tabs" role="tablist" aria-label="What loadam generates" tabindex="-1" onkeydown={onKey}>
    {#each OUTPUTS as o, i}
      <button
        id="out-tab-{i}"
        role="tab"
        class="outs__tab"
        aria-selected={active === i}
        aria-controls="out-panel"
        tabindex={active === i ? 0 : -1}
        onclick={() => (active = i)}
      >
        <span class="outs__n">0{i + 1}</span>
        <span class="outs__name">{o.tab}</span>
        <span class="outs__tool">{o.tool}</span>
      </button>
    {/each}
  </div>

  <div id="out-panel" class="outs__panel" role="tabpanel" aria-labelledby="out-tab-{active}">
    <div class="outs__copy">
      <h3>{current.title}</h3>
      <p>{current.body}</p>
      <ul>
        {#each current.points as p}
          <li>{p}</li>
        {/each}
      </ul>
      <div class="cmd">
        <span class="cmd__prompt">$</span>
        <code>{current.cmd}</code>
      </div>
      <a class="outs__more" href={current.href}>Read the {current.tab.toLowerCase()} docs →</a>
    </div>

    <div class="window outs__code">
      <div class="window__bar">
        <span>{current.file}</span>
        <span class="outs__gen">generated</span>
      </div>
      <pre class="window__body">{@html current.code}</pre>
    </div>
  </div>
</div>

<style>
  .outs {
    border: 1px solid var(--line);
  }
  .outs__tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border-bottom: 1px solid var(--line);
  }
  .outs__tab {
    display: grid;
    grid-template-columns: auto 1fr;
    grid-template-rows: auto auto;
    column-gap: 12px;
    row-gap: 2px;
    align-items: baseline;
    text-align: left;
    padding: 18px 20px;
    background: var(--bg);
    color: var(--fg-2);
    border: 0;
    border-right: 1px solid var(--line);
    font: inherit;
    cursor: pointer;
  }
  .outs__tab:last-child {
    border-right: 0;
  }
  .outs__tab:hover {
    background: var(--bg-2);
    color: var(--fg);
  }
  .outs__tab[aria-selected="true"] {
    background: var(--lime);
    color: var(--lime-ink);
  }
  .outs__n {
    grid-row: span 2;
    font-family: var(--font-mono);
    font-size: 12px;
    opacity: 0.6;
  }
  .outs__name {
    font-size: 17px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .outs__tool {
    font-family: var(--font-mono);
    font-size: 12px;
    opacity: 0.7;
  }
  .outs__panel {
    display: grid;
    grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
  }
  .outs__copy {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: start;
    gap: 20px;
    padding: 40px;
    border-right: 1px solid var(--line);
  }
  .outs__copy h3 {
    font-size: clamp(24px, 2.4vw, 32px);
    letter-spacing: -0.03em;
    line-height: 1.1;
  }
  .outs__copy ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 10px;
  }
  .outs__copy li {
    position: relative;
    padding-left: 22px;
    color: var(--fg);
    font-size: 15px;
  }
  .outs__copy li::before {
    content: "";
    position: absolute;
    left: 0;
    top: 0.5em;
    width: 8px;
    height: 8px;
    background: var(--lime);
    outline: 1px solid var(--line);
  }
  .outs__more {
    font-weight: 600;
    text-decoration: underline;
    text-decoration-color: var(--lime);
    text-decoration-thickness: 2px;
    text-underline-offset: 5px;
  }
  .outs__code {
    border: 0;
    min-height: 100%;
  }
  .outs__gen {
    margin-left: auto;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    font-size: 11px;
  }

  @media (max-width: 900px) {
    .outs__tabs { grid-template-columns: repeat(2, 1fr); }
    .outs__tab:nth-child(2) { border-right: 0; }
    .outs__tab:nth-child(-n + 2) { border-bottom: 1px solid var(--line); }
    .outs__panel { grid-template-columns: minmax(0, 1fr); }
    .outs__copy { border-right: 0; border-bottom: 1px solid var(--line); padding: 28px 24px; }
  }
</style>
