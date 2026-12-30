import { createHash, generateKeyPairSync, sign } from "node:crypto";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { Model, type Parameter } from "../src/schema/model.js";
import { entryFile, entryYaml, replaceParams } from "../src/sync/entry-yaml.js";
import { planParams } from "../src/sync/params.js";
import { assertSigned } from "../src/sync/signature.js";

const temperature = (max: number): Parameter => ({
  path: "temperature",
  type: "number",
  label: "Temperature",
  description: "Controls randomness.",
  range: { min: 0, max },
  group: "sampling",
});
const topK: Parameter = {
  path: "top_k",
  type: "integer",
  label: "Top K",
  description: "Limits sampling.",
  group: "sampling",
};

const entry = (model: string, extra: Partial<Model> = {}): Model => ({
  provider: "google",
  authType: "api_key",
  apiSurface: "openai-chat-completions",
  model,
  params: [temperature(2), topK],
  ...extra,
});

const offered = (id: string, extra: Record<string, unknown> = {}) => ({
  provider: "gemini",
  auth_type: "api_key",
  id,
  status: "active",
  api_surface: "openai-chat-completions",
  params: [temperature(2), topK],
  ...extra,
});

const catalog = (...models: unknown[]) => ({
  schema_version: 1,
  providers: [{ id: "gemini", aliases: ["google"] }, { id: "elsewhere" }],
  models,
});

describe("planParams", () => {
  it("changes nothing when only the order of parameters and keys differs", () => {
    const { group, ...rest } = topK;
    const plan = planParams(
      catalog(offered("a", { params: [{ group, ...rest }, temperature(2)] })),
      [entry("a")],
    );
    expect(plan).toEqual({ added: [], updated: [], removals: [], skipped: [] });
  });

  it("updates the parameters of an entry and reports the removed ones", () => {
    const current = entry("a", { status: "deprecated" });
    const plan = planParams(catalog(offered("a", { params: [temperature(1)] })), [current]);
    expect(plan.updated).toEqual([{ entry: current, params: [temperature(1)] }]);
    expect(plan.removals).toEqual([{ modelId: "google/a", path: "top_k" }]);
  });

  it("adds a new model, keeping a pathed id as its wire id", () => {
    const plan = planParams(catalog(offered("org/b")), [entry("a")]);
    expect(plan.added).toEqual([entry("b", { wireId: "org/b" })]);
  });

  it("finds an entry by its wire id or by its name", () => {
    const entries = [entry("a", { wireId: "org/a" }), entry("b", { wireId: "google/b" })];
    const plan = planParams(
      catalog(offered("org/a"), offered("b"), offered("b", { wire_id: "google/b" })),
      entries,
    );
    expect(plan).toEqual({ added: [], updated: [], removals: [], skipped: [] });
  });

  it("leaves alone what the catalog does not describe, offer or place", () => {
    const plan = planParams(
      catalog(
        offered("b", { params: null }),
        offered("c", { status: "retired" }),
        offered("d", { provider: "elsewhere" }),
      ),
      [entry("a")],
    );
    expect(plan).toEqual({ added: [], updated: [], removals: [], skipped: [] });
  });

  it("skips one bad model and still takes the others", () => {
    const stream = { ...topK, path: "stream" };
    const plan = planParams(
      catalog(
        offered("bad", { params: [stream] }),
        offered("a", { api_surface: "openai-responses" }),
        offered("one/b"),
        offered("two/b"),
      ),
      [entry("a")],
    );
    expect(plan.added.map((m) => m.wireId)).toEqual(["one/b"]);
    expect(plan.skipped.map((s) => s.model)).toEqual([
      "google/bad (api_key)",
      "google/a (api_key)",
      "google/two/b (api_key)",
    ]);
  });

  it("refuses a catalog version it does not know", () => {
    expect(() => planParams({ ...catalog(), schema_version: 2 }, [])).toThrow("unknown catalog");
  });
});

describe("entry files", () => {
  it("writes an entry that reads back the same", () => {
    const added = entry("b", { wireId: "org/b", authType: "subscription" });
    expect(entryFile(added)).toBe("google/b-subscription.yaml");
    const text = entryYaml(added);
    expect(text.startsWith("# yaml-language-server: $schema=")).toBe(true);
    expect(Model.parse(yaml.load(text, { schema: yaml.JSON_SCHEMA }))).toEqual(added);
  });

  it("replaces only the parameters, and folds long texts as the file does", () => {
    const long = { ...topK, description: "word ".repeat(40).trim() };
    const current = entry("a", { params: [long] });
    const folded = `# note\nstatus: active\n${yaml.dump({ params: [long] }, { lineWidth: 100 })}`;
    const next = replaceParams(folded, current, [long, temperature(1)]);
    expect(next.startsWith(folded)).toBe(true);
    expect(next).toContain("max: 1");
  });

  it("refuses a file whose params block is not the last one", () => {
    expect(() => replaceParams("params: []\nstatus: active\n", entry("a"), [])).toThrow("last");
    expect(() => replaceParams("model: a\n", entry("a"), [])).toThrow("no params");
  });
});

describe("assertSigned", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const keyId = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  const header = `ed25519:${keyId}:${sign(null, Buffer.from("body"), privateKey).toString("base64")}`;
  const key = raw.toString("base64");

  it("accepts only the signed bytes, from a known key", () => {
    expect(() => assertSigned("body", header, `bad, ${key}`)).not.toThrow();
    expect(() => assertSigned("other", header, key)).toThrow("does not match");
    expect(() => assertSigned("body", header, "bad")).toThrow("unknown key");
    expect(() => assertSigned("body", null, key)).toThrow("not signed");
  });
});
