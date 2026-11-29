import { describe, expect, it } from "vitest";
import parameterCapabilities from "../parameter-capabilities.json";
import { CATALOG } from "../src/generated/data.js";
import { parseParams } from "../src/parse.js";

describe("bundled parameter capabilities", () => {
  it("lists only configurable parameters on exact catalog routes", () => {
    const identities = new Set<string>();
    for (const route of parameterCapabilities.routes) {
      const identity = JSON.stringify([
        route.provider,
        route.authType,
        route.apiSurface,
        route.model,
      ]);
      expect(identities.has(identity)).toBe(false);
      identities.add(identity);
      const model = CATALOG.find(
        (entry) =>
          entry.provider === route.provider &&
          entry.authType === route.authType &&
          entry.apiSurface === route.apiSurface &&
          entry.model === route.model,
      );
      expect(model).toBeDefined();
      expect(model?.params.map((param) => param.path)).toEqual(
        expect.arrayContaining(route.params),
      );
    }

    expect(parameterCapabilities.routes).toContainEqual({
      provider: "google",
      authType: "api_key",
      apiSurface: "google-generate-content",
      model: "gemini-2.5-flash-lite",
      params: ["generationConfig.topK"],
    });
  });

  it("preserves validation of a previously saved parameter without a capability entry", () => {
    const params = { "generationConfig.topK": 8 };
    expect(parseParams("google/gemini-3.6-flash", params)).toEqual({
      success: true,
      value: params,
    });
  });
});
