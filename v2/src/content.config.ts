import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";
import { allTags, isCategory } from "./tags";

const tagNames = allTags.map((t) => t.name) as [string, ...string[]];

// Posts are Markdown files under src/content/posts/<year>/YYYY-MM-<slug>.md.
// The URL is /<slug>/: the front matter `slug`, or the file name without its
// leading YYYY-MM-. These are the same URLs the Ghost site used.
const posts = defineCollection({
  loader: glob({
    pattern: "**/*.md",
    base: "./src/content/posts",
    generateId: ({ entry, data }) =>
      (data.slug as string | undefined) ?? entry.split("/").pop()!.replace(/\.md$/, "").replace(/^\d{4}-\d{2}-/, ""),
  }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date(),
    tags: z
      .array(z.enum(tagNames))
      .min(1)
      .refine((tags) => isCategory(tags[0]), { message: "the first tag must be a category (see src/tags.ts)" }),
    excerpt: z.string().max(300),
    slug: z.string().optional(),
    featured: z.boolean().default(false),
    draft: z.boolean().default(false),
  }),
});

export const collections = { posts };
