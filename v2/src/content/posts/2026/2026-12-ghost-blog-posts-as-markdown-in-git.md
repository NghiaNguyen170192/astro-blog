---
title: "Writing Ghost posts as Markdown in Git: an Admin API sync with tags, diagrams and code highlighting"
date: 2026-12-01
tags: [DevOps, GitOps, Home Lab]
featured: true
excerpt: "Ghost keeps posts in its database, but I wanted mine in Git next to the server that runs it. A small Node script pushes Markdown files through the Ghost Admin API: upserts by slug, a fixed tag list with clean URLs, Mermaid diagrams that survive Ghost's editor, and Prism highlighting."
---

This blog runs on Ghost in my [k3s home lab](/home-lab-compose-to-k3s-gitops/). Ghost stores posts in MySQL and expects you to write in its editor, which is pleasant, but I wanted my posts somewhere I could version, review, search and edit in bulk: the same Git repository that describes the server. So every post on this blog is a Markdown file, pushed to Ghost by a small script through the **Admin API**. This post explains how it works, including the parts that weren't obvious.

## A post is a file

```markdown
---
title: "Moving my home lab from Docker Compose to k3s"
date: 2026-11-10
tags: [DevOps, Kubernetes, GitOps, Home Lab]
excerpt: "One or two sentences for cards and search results."
---

Body in Markdown.
```

Files live in `blog/posts/<year>/YYYY-MM-<slug>.md`. The slug defaults to the file name without the date prefix, and it's the **key**: the script looks up a post with that slug and updates it, or creates it if there's none. Running the sync twice changes nothing; running it after an edit updates exactly that post.

## The sync script

It's about 250 lines of Node with three dependencies: `@tryghost/admin-api`, `gray-matter` for front matter and `marked` for Markdown. For each file it:

1. Parses the front matter and validates it (title, date, tags, excerpt length).
2. Converts the Markdown to HTML.
3. Browses Ghost for a post with that slug, then edits it (passing `updated_at`, which Ghost requires to detect conflicting edits) or adds it.

Posts are sent with `source: "html"`. Ghost converts the HTML into its own editor format, which matters for the next two sections.

Options cover the everyday cases: `--dry-run` parses everything without touching Ghost, `--only 2026-11` limits the run to matching files, `--draft` creates drafts for review, and `--html <prefix>` writes local preview pages.

A GitHub workflow runs the dry run on every pull request and the real sync on every push to `main` that touches the posts, so publishing is a merge.

## Tags with clean URLs

My first version sent tags by name, and Ghost created them as needed. Two problems: a typo created a new tag page, and Ghost turned ".NET" into the slug `net`.

Now a `tags.mjs` file defines the only allowed tags, each with a name, slug and description:

```javascript
export const categories = [
  { name: ".NET", slug: "dotnet", description: "C#, ASP.NET Core and the .NET platform..." },
  { name: "Dynamics 365 & Power Platform", slug: "dynamics-365-power-platform", description: "..." },
  // DevOps, AI, Tips & Tricks
];
export const topics = [ /* C#, Kubernetes, Dataverse, ... */ ];
```

The sync refuses a post that uses an unknown tag, or whose first tag (Ghost's *primary* tag, shown on cards) isn't a category. Before syncing posts, it creates any missing tags with their slugs and descriptions and updates changed ones, then links posts to tags **by id**. A `--prune-tags` option lists tags that no post or page uses and aren't in the file, and deletes them only with `--yes`.

One lesson from that option: Ghost's filter language rejected some unquoted tag slugs with an unhelpful "Request not understood" error. Quoting the value (`tag:'some-slug'`) fixed it.

## Mermaid diagrams that survive the editor

Some posts have diagrams written as fenced `mermaid` blocks. Ghost has no built-in Mermaid support, and its HTML conversion would turn a `<pre>` into a plain code card. The trick is Ghost's **HTML card markers**: HTML wrapped in these comments is kept exactly as-is.

```javascript
marked.use({
  renderer: {
    code({ text, lang }) {
      if (lang !== "mermaid") return false;   // default rendering for everything else
      return `<!--kg-card-begin: html-->\n<div class="mermaid">\n${escapeHtml(text)}\n</div>\n<!--kg-card-end: html-->\n`;
    },
  },
});
```

Posts with a diagram also get a small script in their own **footer code injection** (a per-post field in the Admin API) that loads Mermaid and draws the diagrams, with the dark theme when the site is in dark mode. Posts without diagrams get nothing extra. The sync sets the field on every run, so a post that loses its last diagram also loses the script.

Newsletters and RSS readers show the diagram source as text, which is an acceptable trade-off for me.

## Code highlighting

Ghost doesn't colour code blocks by itself. Highlighting is site-wide [Prism](https://prismjs.com) with its autoloader, a language label and a copy button, pasted once into Ghost's **site code injection** (the Admin API can't change site settings, so that step is manual). The snippet lives in the repository as `code-injection.html`, so it's versioned like everything else, and the `--html` preview pages include it, so a local preview looks like the real site.

## What I like about it

- **Posts are reviewable.** A pull request shows exactly what changes, including tags and front matter.
- **Bulk edits are trivial.** Renaming a tag across every post is a search and replace and one sync.
- **Validation happens before publishing.** Unknown tags, missing titles, overlong excerpts and duplicate slugs fail the dry run in CI.
- **Ghost stays Ghost.** Readers get its themes, tag pages, search and RSS; I just don't write in its editor.

The one rule to remember: the Markdown is the source of truth. An edit made in the Ghost editor is overwritten by the next sync of that file, so all changes go through Git, the same as everything else on the server.
