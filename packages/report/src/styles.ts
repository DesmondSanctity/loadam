/**
 * The report's stylesheet. Same system as loadam.dev: black and white do the
 * work, lime marks the one thing that matters (a pass, the slowest endpoint,
 * the p95 bar), 1px square borders, no shadows or gradients, system type.
 */

const LIGHT =
  "--bg:#fff;--bg-2:#f4f4f2;--bg-3:#e9e9e6;--fg:#000;--fg-2:#4a4a4a;--fg-3:#767676;--line:#000;--line-soft:#dcdcd8;--ok-text:#3f6a00;--b2:#3a3a3a;--b3:#a3a39e;color-scheme:light;";
const DARK =
  "--bg:#000;--bg-2:#0e0e0e;--bg-3:#1f1f1f;--fg:#fff;--fg-2:#b4b4b4;--fg-3:#8a8a8a;--line:#fff;--line-soft:#2a2a2a;--ok-text:#c6ff3d;--b2:#d0d0d0;--b3:#6a6a6a;color-scheme:dark;";

export const STYLES = `
:root{--lime:#c6ff3d;--ink:#0a0a0a;--warn:#ffb020;--fail:#ff4d2e;
--sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--mono:ui-monospace,"SF Mono",Menlo,Monaco,Consolas,"Liberation Mono",monospace;${LIGHT}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${DARK}}}
:root[data-theme="dark"]{${DARK}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
.report{max-width:1180px;margin:0 auto;padding:0 24px 64px}
code,pre,.m,.mono{font-family:var(--mono)}
code{font-size:.9em}
a{color:inherit;text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}
a:hover{text-decoration-thickness:2px}
h1,h2,h3{margin:0;letter-spacing:-.01em}
.dim{color:var(--fg-3)}
.sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
html:not(.js) .js-only{display:none!important}
:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
button{font:inherit;color:inherit}

/* top bar */
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:700;font-size:17px;letter-spacing:-.02em;text-decoration:none}
.mark{width:24px;height:24px;display:block}
.mark-bg{fill:var(--fg)}
.mark-line{stroke:var(--bg)}
.top-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.btn{background:var(--bg);border:1px solid var(--line-soft);padding:6px 12px;font-size:13px;cursor:pointer}
.btn:hover{border-color:var(--fg)}

/* verdict */
.verdict{padding:44px 0 36px;border-bottom:1px solid var(--line-soft)}
.eyebrow{margin:0 0 10px;font-size:13px;color:var(--fg-2)}
.eyebrow code{color:var(--fg);word-break:break-all}
h1{font-size:clamp(28px,4.4vw,44px);line-height:1.08;font-weight:750;letter-spacing:-.025em}
.ver{font-size:.42em;font-weight:500;color:var(--fg-3);letter-spacing:0;vertical-align:middle;font-family:var(--mono)}
.verdict-row{display:flex;align-items:flex-start;gap:18px;margin-top:22px}
.status{flex:none;display:inline-flex;align-items:center;gap:8px;padding:7px 14px;font-weight:750;font-size:15px;line-height:1.3}
.status::before{content:"";width:8px;height:8px;background:currentColor}
.status-ok{background:var(--lime);color:var(--ink)}
.status-warn{background:var(--warn);color:var(--ink)}
.status-bad{background:var(--fail);color:var(--ink)}
.status-muted{background:var(--bg-3);color:var(--fg)}
.verdict-text{margin:2px 0 0;font-size:18px;line-height:1.5;color:var(--fg-2);max-width:68ch}
.why{margin-top:24px;border-left:3px solid var(--fail);padding:2px 0 2px 18px}
.tone-warn .why{border-left-color:var(--warn)}
.why-h{font-size:13px;font-weight:700;margin-bottom:6px}
.why ul{margin:0;padding:0;list-style:none}
.why li{padding:3px 0;font-size:15px}
.why .m{font-size:12px;font-weight:700;min-width:0;margin-right:2px}
.facts{display:flex;flex-wrap:wrap;gap:8px 36px;margin:28px 0 0}
.facts div{display:flex;flex-direction:column}
.facts dt{font-size:12px;color:var(--fg-3)}
.facts dd{margin:0;font-size:14px;font-variant-numeric:tabular-nums}

/* run tabs */
.runs{display:inline-flex;border:1px solid var(--line);margin-top:32px}
.run-tab{background:var(--bg);border:0;padding:8px 18px;font-size:14px;font-weight:600;cursor:pointer;text-transform:capitalize}
.run-tab+.run-tab{border-left:1px solid var(--line)}
.run-tab[aria-selected="true"]{background:var(--fg);color:var(--bg)}

/* tiles */
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:1px;background:var(--line-soft);border:1px solid var(--line-soft);margin-top:32px}
.runs+.tiles,.runs~.tiles{margin-top:16px}
.tile{background:var(--bg);padding:18px 20px 16px;min-width:0}
.tile-l{font-size:13px;color:var(--fg-2)}
.tile-v{font-size:30px;line-height:1.15;font-weight:650;letter-spacing:-.02em;font-variant-numeric:tabular-nums;margin-top:6px;overflow-wrap:anywhere}
.tile-s{font-size:12px;color:var(--fg-3);margin-top:4px}
.tile-bad{box-shadow:inset 0 3px 0 var(--fail)}
.tile-bad .tile-s{color:var(--fg)}

/* panels */
.panel{margin-top:56px}
.panel-h{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 14px;margin-bottom:16px}
.panel-h h2,.run-details summary h2{font-size:21px;font-weight:700}
.panel-sub{margin:0;color:var(--fg-3);font-size:14px}
.note{font-size:13px;color:var(--fg-3);margin:12px 0 0;line-height:1.6}

/* latency ladder */
.lad-plot{position:relative;padding:4px 0 30px}
.lad-row{display:grid;grid-template-columns:64px 1fr 88px;gap:12px;align-items:center;height:30px}
.lad-l{font-size:13px;color:var(--fg-2)}
.lad-track{position:relative;height:12px;z-index:1}
.lad-track i{display:block;height:100%;background:var(--fg)}
.lad-row.hot .lad-track i{background:var(--lime);box-shadow:inset 0 0 0 1px var(--ink)}
.lad-row.hot .lad-l{color:var(--fg);font-weight:700}
.lad-v{font:13px/1 var(--mono);text-align:right;font-variant-numeric:tabular-nums}
.lad-row.hot .lad-v{font-weight:700}
.lad-overlay{position:absolute;top:0;bottom:0;left:76px;right:100px;pointer-events:none}
.lad-tick{position:absolute;top:0;bottom:22px;border-left:1px solid var(--line-soft)}
.lad-tick b{position:absolute;bottom:-22px;transform:translateX(-50%);font:500 11px/1 var(--mono);color:var(--fg-3);white-space:nowrap}
.lad-tick:first-child b{transform:none}
.lad-limit{position:absolute;top:-6px;bottom:22px;border-left:2px dashed var(--fg);z-index:2}
.lad-limit b{position:absolute;top:-16px;left:6px;font:600 11px/1 var(--mono);white-space:nowrap;background:var(--bg);padding:2px 4px}
.lad-limit.over{border-left-color:var(--fail)}
.ladder+.ladder{margin-top:28px}

/* endpoints */
.toolbar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-bottom:12px}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{background:var(--bg);border:1px solid var(--line-soft);padding:5px 11px;font-size:13px;cursor:pointer}
.chip span{color:var(--fg-3);font-variant-numeric:tabular-nums;margin-left:2px}
.chip:hover:not(:disabled){border-color:var(--fg)}
.chip[aria-pressed="true"]{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.chip[aria-pressed="true"] span{color:inherit;opacity:.7}
.chip:disabled{opacity:.4;cursor:default}
.search{flex:1 1 220px;max-width:340px;margin-left:auto}
.search input,.sort-m select{width:100%;font:inherit;font-size:14px;padding:6px 10px;background:var(--bg);color:var(--fg);border:1px solid var(--line-soft);border-radius:0}
.search input:focus,.sort-m select:focus{border-color:var(--fg);outline:none}
.sort-m{display:none}
.table-wrap{overflow-x:auto}
.ep-table{width:100%;border-collapse:collapse;font-size:14px}
.ep-table th{text-align:left;font-size:12px;font-weight:600;color:var(--fg-2);padding:0 12px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
.ep-table th.num{text-align:right}
.ep-table th button{background:none;border:0;padding:0;font:inherit;color:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:4px}
.ep-table th button:hover{color:var(--fg)}
.ep-table th[aria-sort] button{color:var(--fg)}
.ep-table th[aria-sort="ascending"] button::after{content:"↑"}
.ep-table th[aria-sort="descending"] button::after{content:"↓"}
.ep-table>tbody>tr>td{padding:12px;border-bottom:1px solid var(--line-soft);vertical-align:middle}
.ep-row{cursor:pointer}
.ep-row:hover,.ep-row[aria-expanded="true"]{background:var(--bg-2)}
.ep-row[aria-expanded="true"]>td{border-bottom-color:transparent}
.c-ep{min-width:220px}
.m{display:inline-block;min-width:58px;font-size:11px;font-weight:700;letter-spacing:.03em}
.path{font-size:14px;word-break:break-all}
.ep-sum{display:block;font-size:12px;color:var(--fg-3);margin:2px 0 0 62px}
.pill{display:inline-block;padding:2px 8px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap}
.pill-ok{background:var(--lime);color:var(--ink)}
.pill-warn{background:var(--warn);color:var(--ink)}
.pill-bad{background:var(--fail);color:var(--ink)}
.pill-muted{background:var(--bg-3);color:var(--fg-2)}
.rate{font:13px var(--mono);margin-left:8px;color:var(--fg-2);font-variant-numeric:tabular-nums}
.c-res{white-space:nowrap}
.num,.c-reqs{text-align:right;font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.p95{display:flex;align-items:center;gap:10px;min-width:180px}
.p95-v{font:13px var(--mono);width:70px;text-align:right;flex:none;font-variant-numeric:tabular-nums}
.p95-track{flex:1;height:10px;border:1px solid var(--line-soft);background:var(--bg)}
.p95-track i{display:block;height:100%;background:var(--fg)}
.p95.hot .p95-track i{background:var(--lime);box-shadow:inset 0 0 0 1px var(--ink)}
.p95.hot .p95-v{font-weight:700}
.c-codes .per{display:flex;align-items:center;gap:10px}
.codes{display:flex;gap:2px;width:120px;height:10px;flex:none}
.codes i{display:block;height:100%;min-width:3px;flex-basis:0}
.b1{background:var(--bg-3)}.b2{background:var(--b2)}.b3{background:var(--b3)}.b4{background:var(--warn)}.b5{background:var(--fail)}
.codes-n{font-size:12px;color:var(--fg-3);white-space:nowrap}
.legend{display:inline-flex;gap:6px 12px;flex-wrap:wrap;align-items:center;margin-left:4px}
.legend i,.sw{display:inline-block;width:10px;height:10px;margin-right:4px;vertical-align:-1px}
.c-x{width:28px;text-align:center}
.chev{display:inline-block;width:8px;height:8px;border-right:1.5px solid var(--fg-2);border-bottom:1.5px solid var(--fg-2);transform:rotate(45deg) translateY(-2px);transition:transform .15s}
.ep-row[aria-expanded="true"] .chev{transform:rotate(225deg) translate(-2px,0)}
.ep-detail>td{background:var(--bg-2);padding:4px 16px 20px 16px}
.detail{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:20px 32px}
.d-block h3{font-size:12px;font-weight:700;color:var(--fg-2);margin:12px 0 6px}
.d-block p{margin:0;font-size:14px}
.mini{width:100%;border-collapse:collapse;font-size:13px}
.mini th{text-align:left;font-weight:600;color:var(--fg-3);font-size:12px;padding:6px 8px 6px 0;border-bottom:1px solid var(--line-soft)}
.mini td{padding:6px 8px 6px 0;border-bottom:1px solid var(--line-soft);vertical-align:top}
.mini th.num,.mini td.num{text-align:right}
.mini tr.sum td{border-bottom:0;font-weight:600}
.dot{display:inline-block;width:8px;height:8px;margin-right:6px}
.dot-ok{background:var(--lime);box-shadow:inset 0 0 0 1px var(--ink)}.dot-warn{background:var(--warn)}.dot-bad{background:var(--fail)}.dot-muted{background:var(--bg-3)}
.tags{margin-top:6px!important;display:flex;gap:6px;flex-wrap:wrap}
.tag{font-size:12px;border:1px solid var(--line-soft);padding:1px 7px;color:var(--fg-2)}
.pager{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px 16px;margin-top:14px}
.pager[hidden]{display:none}
.pager-info{margin:0;font-size:13px;color:var(--fg-2);font-variant-numeric:tabular-nums}
.pager-btns{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.pg{min-width:34px;height:32px;padding:0 8px;background:var(--bg);border:1px solid var(--line-soft);font-size:13px;font-variant-numeric:tabular-nums;cursor:pointer}
.pg:hover:not(:disabled){border-color:var(--fg)}
.pg.cur{background:var(--fg);color:var(--bg);border-color:var(--fg);cursor:default}
.pg:disabled{opacity:.35;cursor:default}
.pg-gap{padding:0 4px;color:var(--fg-3)}
.empty{padding:24px 12px;color:var(--fg-3);margin:0}
.thr td{vertical-align:middle}

/* findings */
.findings{list-style:none;margin:0;padding:0}
.finding{border:1px solid var(--line-soft);padding:14px 16px}
.finding+.finding{border-top:0}
.finding-h{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.finding p{margin:8px 0 0;color:var(--fg-2)}
.finding details,.skipped{margin-top:10px}
summary{cursor:pointer}
.finding summary,.skipped summary{font-size:13px;color:var(--fg-2)}
.finding pre,.raw{margin:8px 0 0;padding:12px 14px;background:var(--bg-2);border:1px solid var(--line-soft);font-size:12px;line-height:1.5;overflow-x:auto;white-space:pre-wrap;word-break:break-word}
.skipped ul{margin:8px 0 0;padding-left:18px;font-size:14px;color:var(--fg-2)}

/* run details */
.run-details summary{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 14px;list-style:none;padding:16px 0;border-top:1px solid var(--line-soft);border-bottom:1px solid var(--line-soft)}
.run-details summary::-webkit-details-marker{display:none}
.run-details summary::after{content:"+";margin-left:auto;font:400 22px/1 var(--mono)}
.run-details[open] summary::after{content:"−"}
.kv{display:grid;grid-template-columns:minmax(120px,200px) 1fr;margin:0;font-size:14px}
.kv div{display:contents}
.kv dt{color:var(--fg-3);padding:8px 12px 8px 0;border-bottom:1px solid var(--line-soft)}
.kv dd{margin:0;padding:8px 0;border-bottom:1px solid var(--line-soft);word-break:break-all}
.foot{margin-top:56px;padding-top:16px;border-top:1px solid var(--line);font-size:13px;color:var(--fg-3)}

/* tooltip */
.tip{position:fixed;z-index:20;pointer-events:none;background:var(--fg);color:var(--bg);font:12px/1.3 var(--mono);padding:5px 8px;white-space:nowrap;transform:translate(-50%,calc(-100% - 10px))}

@media (max-width:760px){
  .report{padding:0 16px 48px}
  .top-actions .btn:not([data-theme-toggle]):not([data-loadam-download="html"]){display:none}
  .verdict{padding:32px 0 28px}
  .verdict-row{flex-direction:column;gap:12px}
  .verdict-text{font-size:16px}
  .tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
  .tile{padding:14px}
  .tile-v{font-size:24px}
  .lad-row{grid-template-columns:52px 1fr 72px;gap:8px}
  .lad-overlay{left:60px;right:80px}
  .lad-tick:nth-child(even):not(:last-of-type) b{display:none}
  .search{max-width:none;margin-left:0;flex-basis:100%}
  .sort-m{display:block;flex-basis:100%}
  .ep-table thead{display:none}
  .ep-table,.ep-table>tbody,.ep-table>tbody>tr,.ep-table>tbody>tr>td{display:block}
  .ep-table>tbody>tr.ep-row{display:grid;grid-template-columns:1fr auto;gap:8px 12px;padding:14px 4px;border-bottom:1px solid var(--line-soft)}
  .ep-table>tbody>tr>td{padding:0;border:0}
  .ep-row>td.c-ep{grid-column:1/2;min-width:0}
  .ep-row>td.c-x{grid-column:2;grid-row:1;align-self:start;padding-top:4px}
  .ep-row>td.c-res,.ep-row>td.c-reqs,.ep-row>td.c-p95,.ep-row>td.c-codes{grid-column:1/-1;display:flex;align-items:center;gap:12px;text-align:left}
  .ep-row>td.c-res::before,.ep-row>td.c-reqs::before,.ep-row>td.c-p95::before,.ep-row>td.c-codes::before{content:attr(data-label);font:12px var(--sans);color:var(--fg-3);width:84px;flex:none}
  .ep-row>td .per{flex:1;min-width:0}
  .p95{min-width:0}
  .p95-v{width:auto;text-align:left}
  .ep-sum{margin-left:0}
  .ep-detail>td{padding:4px 12px 16px}
  .kv{grid-template-columns:1fr}
  .kv dt{border-bottom:0;padding-bottom:0}
}
@media print{
  .top-actions,.toolbar,.runs,.tip,.c-x{display:none!important}
  .report{max-width:none;padding:0}
  .panel{break-inside:avoid-page}
  .ep-row{break-inside:avoid}
  .run-details>*:not(summary){display:block}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;
