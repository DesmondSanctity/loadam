// Builds /llms.txt and /llms-full.txt (https://llmstxt.org) from the docs
// collection, in sidebar order.
import { type CollectionEntry, getCollection } from "astro:content";
import { sidebar } from "./docs-nav.mjs";

const SITE = "https://loadam.pages.dev";

export const INTRO = `# loadam

> loadam reads an OpenAPI 3.x spec and generates plain code you own: a k6 load test, a Schemathesis contract test suite, a drift check against your live API, and an MCP server so AI agents can call the API. Open source, Apache 2.0. Install with \`npm i -g loadam\` or run \`npx loadam\`.

Every command takes a spec path. \`loadam test ./openapi.yaml\` is the usual starting point.`;

interface Section {
  label: string;
  pages: { entry: CollectionEntry<"docs">; url: string }[];
}

type NavItem = { label: string; link?: string; items?: NavItem[] };

/** Docs pages grouped by sidebar section, in sidebar order. */
export async function docsSections(): Promise<Section[]> {
  const entries = await getCollection("docs");
  const byLink = new Map(entries.map((e) => [`/${e.id.replace(/\/index$/, "")}`, e]));
  const page = (link: string) => {
    const entry = byLink.get(link.replace(/\/$/, ""));
    return entry ? [{ entry, url: `${SITE}${link}` }] : [];
  };

  const sections: Section[] = [{ label: "Docs", pages: [] }];
  for (const item of sidebar as NavItem[]) {
    if (item.link) sections[0]!.pages.push(...page(item.link));
    if (item.items) {
      sections.push({
        label: item.label,
        pages: item.items.flatMap((i) => (i.link ? page(i.link) : [])),
      });
    }
  }
  return sections.filter((s) => s.pages.length > 0);
}

/** MDX body as plain Markdown: drop MDX imports, turn cards into links. Code fences are left alone. */
export function toMarkdown(body: string): string {
  let inFence = false;
  const out: string[] = [];
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) {
      out.push(line);
      continue;
    }
    if (/^import\s.+from\s/.test(line)) continue;
    if (/^\s*<\/?(CardGrid|Card)\b[^>]*>\s*$/.test(line)) continue;
    const card = line.match(
      /<LinkCard\s+title="([^"]*)"\s+description="([^"]*)"\s+href="([^"]*)"\s*\/>/,
    );
    if (card) {
      const [, title, desc, href] = card;
      out.push(`- [${title}](${href!.startsWith("/") ? SITE + href : href}): ${desc}`);
      continue;
    }
    out.push(line.replace(/\]\((\/[^)]*)\)/g, `](${SITE}$1)`));
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
