import type { APIRoute } from "astro";
import { INTRO, docsSections, toMarkdown } from "~/llms";

export const GET: APIRoute = async () => {
  const sections = await docsSections();
  const pages = sections.flatMap((s) => s.pages);
  const body = [
    INTRO,
    ...pages.map(
      ({ entry, url }) =>
        `---\n\n# ${entry.data.title}\n\nSource: ${url}\n\n${toMarkdown(entry.body ?? "")}`,
    ),
  ].join("\n\n");
  return new Response(`${body}\n`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
