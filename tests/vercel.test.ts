import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import notFoundPage from "../api/not-found.js";
import notFound from "../api/v1/not-found.js";
import { renderShell } from "../src/build/render.js";

const vercelJson = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as {
  rewrites: { source: string; destination: string }[];
};

describe("Vercel deployment", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers API misses with a JSON 404", async () => {
    const res = await notFound.fetch();
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("answers other misses with the HTML 404 page and a 404 status", async () => {
    const res = await notFoundPage.fetch();
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toMatch(/not found/i);
  });

  it("rewrites /mcp to the MCP function and misses to the 404 functions, last", () => {
    expect(vercelJson.rewrites).toEqual([
      { source: "/mcp", destination: "/api/mcp" },
      { source: "/api/v1/(.*)", destination: "/api/v1/not-found" },
      { source: "/(.*)", destination: "/api/not-found" },
    ]);
  });

  const shell = () =>
    renderShell(
      {
        title: "t",
        description: "d",
        canonicalUrl: "https://modelparams.dev/",
        structuredData: "{}",
        providerHubs: [],
      },
      "<p>body</p>",
    );

  it("adds the Web Analytics script only to builds that run on Vercel", async () => {
    vi.stubEnv("VERCEL", "");
    expect(await shell()).not.toContain("/_vercel/insights/script.js");
    vi.stubEnv("VERCEL", "1");
    expect(await shell()).toContain("/_vercel/insights/script.js");
  });
});
