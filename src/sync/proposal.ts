import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod";
import { Model, type Model as ModelType } from "../schema/model.js";

/**
 * A catalog proposal: complete entries for this repo to write, sent by
 * Manifest's catalog after it checked them against the provider with real
 * requests. The catalog decides what changes; this repo owns how it is
 * written, regenerated and validated.
 *
 * - `add` creates entries that do not exist yet.
 * - `update` / `narrow` / `revert` replace entries that exist, keeping the
 *   same provider, auth type and model.
 */
export const ProposalKind = z.enum(["add", "update", "narrow", "revert"]);

export const Proposal = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/, "id must be a lowercase slug"),
    kind: ProposalKind,
    title: z.string().min(1).max(120),
    body: z.string().min(1).max(20_000),
    entries: z.array(Model).min(1).max(4),
    allowParamRemoval: z.boolean(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const files = p.entries.map(entryFile);
    if (new Set(files).size !== files.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["entries"],
        message: "an entry is listed twice",
      });
    }
    if (p.allowParamRemoval && (p.kind === "add" || p.kind === "update")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["allowParamRemoval"],
        message: "only a narrow or revert proposal may remove parameters",
      });
    }
  });
export type Proposal = z.infer<typeof Proposal>;

/** `models/<provider>/<model>.yaml`, or `<model>-subscription.yaml` for a plan entry. */
export function entryFile(entry: Pick<ModelType, "provider" | "model" | "authType">): string {
  const name = entry.authType === "api_key" ? entry.model : `${entry.model}-subscription`;
  return path.join(entry.provider, `${name}.yaml`);
}

const HEADER = "# yaml-language-server: $schema=https://modelparams.dev/api/v1/schema.json\n";
const ENTRY_KEYS = [
  "provider",
  "authType",
  "apiSurface",
  "model",
  "wireId",
  "contextWindow",
  "modalities",
  "status",
  "replacement",
  "shutdownOn",
  "params",
] as const;
const PARAM_KEYS = [
  "path",
  "type",
  "label",
  "description",
  "default",
  "values",
  "range",
  "group",
  "applicability",
] as const;

function ordered<T extends object>(value: T, keys: readonly string[]): Record<string, unknown> {
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/** The YAML text of an entry, in the key order the repo's files use (nested objects too). */
export function entryYaml(entry: ModelType): string {
  const body = ordered(entry, ENTRY_KEYS);
  if (entry.modalities) body.modalities = ordered(entry.modalities, ["input", "output"]);
  body.params = entry.params.map((p) => {
    const param = ordered(p, PARAM_KEYS);
    if ("range" in p && p.range) param.range = ordered(p.range, ["min", "max", "step"]);
    if (p.applicability) param.applicability = ordered(p.applicability, ["only", "except"]);
    return param;
  });
  return HEADER + yaml.dump(body, { lineWidth: 100, noRefs: true, schema: yaml.JSON_SCHEMA });
}

export interface ApplyResult {
  written: string[];
  unchanged: string[];
}

/**
 * Writes a proposal's entries under `modelsDir`. Refuses to overwrite on
 * `add`, and on the other kinds refuses a file that does not exist or that
 * describes another model. Throws before writing anything when one entry is
 * refused, so a proposal lands whole or not at all.
 */
export async function applyProposal(p: Proposal, modelsDir: string): Promise<ApplyResult> {
  const plans: Array<{ file: string; text: string; current: string | null }> = [];
  for (const entry of p.entries) {
    const file = path.join(modelsDir, entryFile(entry));
    const current = await fs.readFile(file, "utf8").catch(() => null);
    const text = entryYaml(entry);
    if (p.kind === "add" && current !== null && current !== text) {
      throw new Error(`${entryFile(entry)} already exists: an add proposal never overwrites`);
    }
    if (p.kind !== "add") assertSameModel(current, entry);
    plans.push({ file, text, current });
  }
  const result: ApplyResult = { written: [], unchanged: [] };
  for (const plan of plans) {
    const rel = path.relative(modelsDir, plan.file);
    if (plan.current === plan.text) {
      result.unchanged.push(rel);
      continue;
    }
    await fs.mkdir(path.dirname(plan.file), { recursive: true });
    await fs.writeFile(plan.file, plan.text, "utf8");
    result.written.push(rel);
  }
  return result;
}

function assertSameModel(current: string | null, entry: ModelType): void {
  if (current === null) {
    throw new Error(`${entryFile(entry)} does not exist: only an add proposal creates files`);
  }
  const raw = yaml.load(current, { schema: yaml.JSON_SCHEMA }) as Partial<ModelType> | null;
  if (
    raw?.provider !== entry.provider ||
    raw?.model !== entry.model ||
    raw?.authType !== entry.authType
  ) {
    throw new Error(`${entryFile(entry)} describes another model`);
  }
}

/** Labels the pull request needs: always `catalog-proposal`, plus the removal override when allowed. */
export function proposalLabels(p: Proposal): string[] {
  return p.allowParamRemoval ? ["catalog-proposal", "allow-param-removal"] : ["catalog-proposal"];
}
