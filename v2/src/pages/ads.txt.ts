// /ads.txt declares which ad networks may sell ads on this site. AdSense asks for
// it once ads are on. It lists your publisher id only when PUBLIC_ADSENSE_CLIENT
// (ca-pub-...) is set at build time.
export function GET() {
  const client = import.meta.env.PUBLIC_ADSENSE_CLIENT as string | undefined;
  const body = client
    ? `google.com, ${client.replace(/^ca-/, "")}, DIRECT, f08c47fec0942fa0\n`
    : "# No ad networks yet.\n";
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
