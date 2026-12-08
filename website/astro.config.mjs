// @ts-check
import mdx from "@astrojs/mdx";
import starlight from "@astrojs/starlight";
import svelte from "@astrojs/svelte";
import { defineConfig } from "astro/config";
import { sidebar } from "./src/docs-nav.mjs";

export default defineConfig({
  site: "https://loadam.pages.dev",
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
      // Starlight already emits canonical, og:title/description/url and a sitemap.
      // These add the share image and the llms.txt pointer to every docs page.
      head: [
        {
          tag: "meta",
          attrs: { property: "og:image", content: "https://loadam.pages.dev/og.png" },
        },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
        {
          tag: "meta",
          attrs: { name: "twitter:image", content: "https://loadam.pages.dev/og.png" },
        },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
        {
          tag: "link",
          attrs: { rel: "alternate", type: "text/plain", title: "llms.txt", href: "/llms.txt" },
        },
      ],
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/DesmondSanctity/loadam" },
      ],
      customCss: ["./src/styles/starlight.css"],
      editLink: {
        baseUrl: "https://github.com/DesmondSanctity/loadam/edit/main/website/",
      },
      sidebar,
      components: {
        // Landing route uses a bespoke layout; Starlight defaults are fine for /docs/*.
      },
    }),
    svelte(),
    mdx(),
  ],
});
