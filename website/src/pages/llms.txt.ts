import type { APIRoute } from "astro";
import { INTRO, docsSections } from "~/llms";

export const GET: APIRoute = async () => {
  const sections = await docsSections();
  const body = [
    INTRO,
    ...sections.map(
      (s) =>
        `## ${s.label}\n\n${s.pages
          .map(
            ({ entry, url }) =>
              `- [${entry.data.title}](${url})${entry.data.description ? `: ${entry.data.description}` : ""}`,
          )
          .join("\n")}`,
    ),
    "## Optional\n\n- [Full docs in one file](https://loadam.pages.dev/llms-full.txt): every page above as Markdown\n- [Source on GitHub](https://github.com/DesmondSanctity/loadam)\n- [npm package](https://www.npmjs.com/package/loadam)",
  ].join("\n\n");
  return new Response(`${body}\n`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
