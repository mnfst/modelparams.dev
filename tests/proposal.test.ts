import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Model } from "../src/schema/model.js";
import {
  Proposal,
  applyProposal,
  entryFile,
  entryYaml,
  proposalLabels,
} from "../src/sync/proposal.js";

const ENTRY = {
  provider: "anthropic",
  authType: "api_key",
  apiSurface: "anthropic-messages",
  model: "claude-test-9-9",
  contextWindow: 1000000,
  status: "active",
  params: [
    {
      path: "output_config.effort",
      type: "enum",
      label: "Effort",
      description: "Controls response thoroughness.",
      values: ["low", "high"],
      group: "reasoning",
    },
    {
      path: "max_tokens",
      type: "integer",
      label: "Max tokens",
      description: "Maximum output tokens.",
      range: { min: 1, max: 128000 },
      group: "generation_length",
    },
  ],
};

function proposal(extra: Record<string, unknown> = {}) {
  return Proposal.parse({
    id: "add-anthropic-claude-test-9-9-20261226",
    kind: "add",
    title: "feat: add claude-test-9-9",
    body: "### What changed\n- Adds it.",
    entries: [ENTRY, { ...ENTRY, authType: "subscription" }],
    allowParamRemoval: false,
    ...extra,
  });
}

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "proposal-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("Proposal", () => {
  it("accepts a well-formed proposal and validates its entries with the model schema", () => {
    expect(proposal().entries).toHaveLength(2);
    expect(() => proposal({ id: "Bad Id" })).toThrow(/lowercase slug/);
    expect(() =>
      proposal({ entries: [{ ...ENTRY, params: [{ ...ENTRY.params[0], default: "max" }] }] }),
    ).toThrow(/enum default/);
    expect(() => proposal({ extra: true })).toThrow();
  });

  it("refuses duplicate entries and removals outside narrow and revert", () => {
    expect(() => proposal({ entries: [ENTRY, ENTRY] })).toThrow(/listed twice/);
    expect(() => proposal({ allowParamRemoval: true })).toThrow(/narrow or revert/);
    expect(proposal({ kind: "narrow", allowParamRemoval: true }).allowParamRemoval).toBe(true);
  });
});

describe("entryYaml", () => {
  it("writes the schema header and the repo's key order, and reads back as the same entry", () => {
    const text = entryYaml(Model.parse({ ...ENTRY, params: [{ ...ENTRY.params[1] }] }));
    expect(text.startsWith("# yaml-language-server: $schema=")).toBe(true);
    const keys = text
      .split("\n")
      .filter((l) => /^[a-zA-Z]/.test(l))
      .map((l) => l.split(":")[0]);
    expect(keys).toEqual([
      "provider",
      "authType",
      "apiSurface",
      "model",
      "contextWindow",
      "status",
      "params",
    ]);
    expect(text).toContain(
      "    range:\n      min: 1\n      max: 128000\n    group: generation_length",
    );
    expect(Model.parse(yaml.load(text))).toEqual(
      Model.parse({ ...ENTRY, params: [ENTRY.params[1]] }),
    );
  });

  it("orders nested keys the repo's way whatever order they arrive in", () => {
    const shuffled = Model.parse({
      ...ENTRY,
      modalities: { output: ["text"], input: ["text", "image"] },
      params: [{ ...ENTRY.params[1], range: { max: 128000, min: 1 } }],
    });
    const text = entryYaml(shuffled);
    expect(text).toContain("modalities:\n  input:\n    - text\n    - image\n  output:\n    - text");
    expect(text).toContain("range:\n      min: 1\n      max: 128000");
  });

  it("names plan files with the -subscription suffix", () => {
    expect(entryFile({ provider: "openai", model: "gpt-x", authType: "subscription" })).toBe(
      path.join("openai", "gpt-x-subscription.yaml"),
    );
  });
});

describe("applyProposal", () => {
  it("creates new entries, and leaves identical ones alone on a second run", async () => {
    const first = await applyProposal(proposal(), dir);
    expect(first.written.sort()).toEqual([
      path.join("anthropic", "claude-test-9-9-subscription.yaml"),
      path.join("anthropic", "claude-test-9-9.yaml"),
    ]);
    const again = await applyProposal(proposal(), dir);
    expect(again).toEqual({ written: [], unchanged: expect.arrayContaining(first.written) });
  });

  it("never overwrites on add, and writes nothing when one entry is refused", async () => {
    const file = path.join(dir, "anthropic", "claude-test-9-9.yaml");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "provider: anthropic\n", "utf8");
    await expect(applyProposal(proposal(), dir)).rejects.toThrow(/never overwrites/);
    await expect(
      fs.access(path.join(dir, "anthropic", "claude-test-9-9-subscription.yaml")),
    ).rejects.toThrow();
  });

  it("replaces an existing entry on update, and refuses a missing or different one", async () => {
    await applyProposal(proposal(), dir);
    const changed = {
      ...ENTRY,
      params: [{ ...ENTRY.params[0], values: ["low", "high", "max"] }, ENTRY.params[1]],
    };
    const result = await applyProposal(proposal({ kind: "update", entries: [changed] }), dir);
    expect(result.written).toEqual([path.join("anthropic", "claude-test-9-9.yaml")]);
    await expect(
      applyProposal(
        proposal({ kind: "update", entries: [{ ...ENTRY, model: "claude-test-0" }] }),
        dir,
      ),
    ).rejects.toThrow(/does not exist/);
    const file = path.join(dir, "anthropic", "claude-test-9-9.yaml");
    await fs.writeFile(
      file,
      entryYaml(Model.parse({ ...ENTRY, provider: "anthropic", model: "other" })),
    );
    await expect(
      applyProposal(proposal({ kind: "update", entries: [ENTRY] }), dir),
    ).rejects.toThrow(/another model/);
  });

  it("labels the pull request, with the removal override only when allowed", () => {
    expect(proposalLabels(proposal())).toEqual(["catalog-proposal"]);
    expect(proposalLabels(proposal({ kind: "revert", allowParamRemoval: true }))).toEqual([
      "catalog-proposal",
      "allow-param-removal",
    ]);
  });
});
