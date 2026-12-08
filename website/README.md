# loadam website

Landing page + docs for [loadam](https://github.com/DesmondSanctity/loadam).

Stack: [Astro 7](https://astro.build) + [Starlight](https://starlight.astro.build) for docs + custom Astro landing + [Svelte 5](https://svelte.dev) islands for interactive bits.

## Develop

Needs Node 22.23.4+ (Astro 7). CI builds the site only in its Node 22 job.

```bash
pnpm install
pnpm dev            # http://localhost:4321
pnpm build          # → ./dist (static output)
pnpm preview        # preview the built site
```

## Structure

```
src/
  pages/index.astro            landing page (custom, not Starlight)
  content/docs/**              docs - MDX, managed by Starlight
  components/landing/**        landing sections (Astro)
  components/islands/**        Svelte 5 islands
  styles/                      global.css (landing) + starlight.css (docs)
  assets/                      logos + mark
```

## Deploy

Framework-agnostic static output. Any of Cloudflare Pages, Vercel, Netlify, or GitHub Pages will work with zero config beyond pointing at `pnpm build` / `dist`.

For Cloudflare Pages: build command `pnpm --filter loadam-website build`, output directory `website/dist`.

## Docs authoring

- Every docs page is MDX under `src/content/docs/`.
- The left sidebar is declared in `astro.config.mjs`.
- Add a page → add its slug to the sidebar → done.
- "Edit this page on GitHub" is wired up via `editLink.baseUrl`.

## Brand

Mono + lime: black and white do the work, lime (`#c6ff3d`) marks the one thing that matters. See [src/styles/global.css](src/styles/global.css) for tokens. (The CLI banner and HTML report still use the older amber → red gradient.)
