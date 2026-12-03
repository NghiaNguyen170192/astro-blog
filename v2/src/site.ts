import { getCollection, type CollectionEntry } from "astro:content";

export const SITE = {
  title: "Nghĩa Nguyễn",
  description: "Notes from building on .NET, Dynamics 365 and the Power Platform, Azure and a small home lab.",
  url: "https://nqtn.dev",
  // Shown on the contact page as a mailto link when set (e.g. "hello@nqtn.dev").
  // Empty: the page offers LinkedIn instead.
  contactEmail: "",
  linkedin: "https://www.linkedin.com/in/nghianguyen170192",
  github: "https://github.com/NghiaNguyen170192",
  credly: "https://www.credly.com/users/nghia-nguyen170192",
};

export type Post = CollectionEntry<"posts">;

// Published posts, newest first. Drafts and future-dated posts are left out of
// production builds, so a post dated ahead appears on the first build after its date.
export async function getPosts(): Promise<Post[]> {
  const now = new Date();
  const posts = await getCollection("posts", ({ data }) => import.meta.env.DEV || (!data.draft && data.date <= now));
  return posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export const postUrl = (post: Post) => `/${post.id}/`;

export const formatDate = (d: Date) =>
  d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const readingMinutes = (body = "") => Math.max(1, Math.round(body.split(/\s+/).length / 220));
