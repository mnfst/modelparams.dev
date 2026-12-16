// GET /api/v1/<anything missing> on Vercel: vercel.json rewrites API misses
// here (rewrites only run when no file or function matches), so API callers
// get a JSON 404 instead of the HTML not-found page. Same body and headers as
// the dist/api/v1/404.html Cloudflare serves for a miss.
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=300, s-maxage=3600",
  "X-Robots-Tag": "noindex",
} as const;

export default {
  async fetch(): Promise<Response> {
    return new Response(JSON.stringify({ error: "not_found" }) + "\n", {
      status: 404,
      headers: HEADERS,
    });
  },
};
