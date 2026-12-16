// Every other miss on Vercel: vercel.json rewrites unmatched paths here
// (rewrites only run when no file or function matches) and this answers with
// the branded dist/404.html and a 404 status, as Cloudflare does.
//
// Without it, Vercel answers misses with the home page and a 200: it detects
// the `express` dependency (only used by the dev server) as an Express app and
// adds a catch-all route to "/". vercel.json ships dist/404.html with this
// function through `includeFiles`; the static build runs before functions.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FALLBACK = "<!doctype html><title>Not found</title><h1>Not found</h1>\n";

let page: string | undefined;

function notFoundPage(): string {
  if (page === undefined) {
    try {
      page = readFileSync(join(process.cwd(), "dist", "404.html"), "utf8");
    } catch {
      page = FALLBACK;
    }
  }
  return page;
}

export default {
  async fetch(): Promise<Response> {
    return new Response(notFoundPage(), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=0, must-revalidate",
      },
    });
  },
};
