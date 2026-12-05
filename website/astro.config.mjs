// @ts-check
import mdx from "@astrojs/mdx";
import starlight from "@astrojs/starlight";
import svelte from "@astrojs/svelte";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://loadam.dev",
  integrations: [
    starlight({
      title: "loadam",
      description:
        "Point loadam at your OpenAPI spec and get load tests, contract tests, and an MCP server as plain code you own.",
      logo: {
        light: "./src/assets/mark-light.svg",
        dark: "./src/assets/mark-dark.svg",
        replacesTitle: false,
      },
      favicon: "/favicon.svg",
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/DesmondSanctity/loadam" },
      ],
      customCss: ["./src/styles/starlight.css"],
      editLink: {
        baseUrl: "https://github.com/DesmondSanctity/loadam/edit/main/website/",
      },
      sidebar: [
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
      ],
      components: {
        // Landing route uses a bespoke layout; Starlight defaults are fine for /docs/*.
      },
    }),
    svelte(),
    mdx(),
  ],
});
