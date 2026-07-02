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
        "Point loadam at an OpenAPI spec. Get a working k6 load test, a Schemathesis contract suite, and an MCP server.",
      logo: {
        src: "./src/assets/mark.svg",
        replacesTitle: false,
      },
      social: {
        github: "https://github.com/DesmondSanctity/loadam",
      },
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
          ],
        },
        {
          label: "Guides",
          items: [
            { label: "CI with GitHub Actions", link: "/docs/guides/ci-github-actions" },
            { label: "Auth profiles", link: "/docs/guides/auth-profiles" },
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
