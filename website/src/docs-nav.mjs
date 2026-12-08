// Docs sidebar. Shared by astro.config.mjs (Starlight's sidebar) and the
// llms.txt routes, so both list the same pages in the same order.
export const sidebar = [
  { label: "Quick start", link: "/docs/quick-start" },
  {
    label: "Commands",
    items: [
      { label: "init", link: "/docs/commands/init" },
      { label: "test", link: "/docs/commands/test" },
      { label: "contract", link: "/docs/commands/contract" },
      { label: "mcp", link: "/docs/commands/mcp" },
      { label: "diff", link: "/docs/commands/diff" },
      { label: "report", link: "/docs/commands/report" },
      { label: "history · show · clean", link: "/docs/commands/history" },
    ],
  },
  {
    label: "Concepts",
    items: [
      { label: "The IR", link: "/docs/concepts/ir" },
      { label: "Resource graph", link: "/docs/concepts/resource-graph" },
      { label: "Session archive", link: "/docs/concepts/session-archive" },
      { label: "HTML report", link: "/docs/concepts/html-report" },
      { label: "Accuracy", link: "/docs/concepts/accuracy" },
    ],
  },
  {
    label: "Guides",
    items: [
      { label: "CI with GitHub Actions", link: "/docs/guides/ci-github-actions" },
      { label: "Auth profiles", link: "/docs/guides/auth-profiles" },
      { label: "Gated endpoints", link: "/docs/guides/gated-endpoints" },
    ],
  },
  {
    label: "Reference",
    items: [{ label: "CLI reference", link: "/docs/reference/cli" }],
  },
];
