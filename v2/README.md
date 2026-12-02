# nqtn.dev blog

A static blog built with [Astro](https://astro.build). Posts are Markdown files in Git, the build turns them into plain HTML, and nginx serves the result. Nothing runs on the server when someone reads a page.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies |
| `npm run dev` | Dev server at http://localhost:4321 with live reload (search is not available here) |
| `npm run build` | Build the site into `dist/`, then build the search index with Pagefind |
| `npm run preview` | Serve `dist/` locally, search included |

## Writing a post

Add a file at `src/content/posts/<year>/YYYY-MM-<slug>.md`:

```markdown
---
title: "The post title"
date: 2027-01-12
tags: [.NET, ASP.NET Core]
excerpt: "One or two sentences for the post list, RSS and search results (at most 300 characters)."
---

The post, in Markdown.
```

- **URL:** `/<slug>/`, taken from the file name without `YYYY-MM-`. Set `slug:` in the front matter to override it. These are the same URLs the Ghost site used.
- **Tags:** only the tags in [src/tags.ts](src/tags.ts) are allowed, and the first one must be a category. The build fails with a clear message otherwise. Each tag with posts gets a page at `/tag/<slug>/`.
- **Optional fields:** `featured: true` puts the post at the top of the home page; `draft: true` keeps it out of the production build.
- **Future dates:** a post dated after the build is left out, and appears on the first build after its date.
- **Code:** fenced code blocks are coloured at build time by Shiki, in light and dark themes.
- **Diagrams:** a fenced `mermaid` block becomes a diagram in the browser. Mermaid loads only on posts that have one.
- **Links between posts:** use `/<slug>/`.

## How it fits together

| Piece | Where |
| --- | --- |
| Posts | `src/content/posts/`, validated by `src/content.config.ts` |
| Site name, description, post helpers | `src/site.ts` |
| Pages | `src/pages/`: home, `[slug]` (posts), `tag/`, `search`, `rss.xml`, `404` |
| Styles | `src/styles/global.css` (plain CSS, follows the system light or dark setting) |
| Search | [Pagefind](https://pagefind.app), indexed after the build from each post's content |
| Sitemap | `@astrojs/sitemap`, at `/sitemap-index.xml` |
| Feed | `/rss.xml` (the old Ghost address `/rss/` redirects to it) |

## Deploying

Push to `main`. The workflow `.github/workflows/publish-v2.yml` (at the repository root) builds the image, pushes `ghcr.io/nghianguyen170192/blog:sha-<commit>`, and sends the tag to the `my-linux-server` repository. There it is written into `k8s/apps/blog/kustomization.yaml`, and Flux rolls it out to nqtn.dev within about a minute. Rolling back means reverting that tag commit in `my-linux-server`.

The deploy step needs the repository secret `SELFHOST_DISPATCH_TOKEN`: a fine-grained token with access to `my-linux-server` only and "Contents: Read and write". Without it the image is still published, and the workflow prints the tag to set by hand.

The `Dockerfile` builds the site and copies `dist/` into unprivileged nginx (uid 101, port 8080). `nginx/default.conf` serves `/healthz` for the Kubernetes probes and sets the cache headers: one year for hashed files under `/_astro/`, an hour for the search index, five minutes for pages.

To try the image locally:

```sh
docker build -t nqtn-blog .
docker run --rm -p 8080:8080 nqtn-blog
```
