import { getPosts, postUrl, formatDate } from "~/site";

// Small list of every post for the search dialog (Ctrl/Cmd+K). Fetched the first
// time the dialog opens, so pages themselves stay light.
export async function GET() {
  const posts = await getPosts();
  const data = posts.map((p) => ({
    t: p.data.title,
    u: postUrl(p),
    d: formatDate(p.data.date),
    e: p.data.excerpt,
    g: p.data.tags,
  }));
  return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
}
