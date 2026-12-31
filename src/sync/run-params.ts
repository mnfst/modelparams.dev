import fs from "node:fs/promises";
import path from "node:path";
import { loadAllModels } from "../data/load.js";
import { MODELS_DIR } from "../data/paths.js";
import { entryFile, entryYaml, replaceParams } from "./entry-yaml.js";
import { MAX_REMOVALS, planParams, type ParamsPlan } from "./params.js";
import { assertSigned } from "./signature.js";

const DEFAULT_URL = "https://catalog.manifest.build/v1/catalog";

async function fetchCatalog(url: string, publicKeys: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { "user-agent": "modelparams.dev parameter sync/1.0" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`fetch ${url} returned HTTP ${response.status}`);
  const body = await response.text();
  assertSigned(body, response.headers.get("x-catalog-signature"), publicKeys);
  return JSON.parse(body);
}

async function write(plan: ParamsPlan): Promise<void> {
  for (const entry of plan.added) {
    // `wx` never overwrites a file.
    await fs.writeFile(path.join(MODELS_DIR, entryFile(entry)), entryYaml(entry), { flag: "wx" });
  }
  for (const { entry, params } of plan.updated) {
    const file = path.join(MODELS_DIR, entryFile(entry));
    await fs.writeFile(file, replaceParams(await fs.readFile(file, "utf8"), entry, params));
  }
}

function report(plan: ParamsPlan): void {
  for (const entry of plan.added) console.log(`  added ${entryFile(entry)}`);
  for (const { entry } of plan.updated) console.log(`  updated ${entryFile(entry)}`);
  for (const { modelId, path: param } of plan.removals) console.log(`  - ${modelId}: ${param}`);
  for (const { model, reason } of plan.skipped) console.warn(`  skipped ${model}: ${reason}`);
  console.log(
    `Parameter sync: ${plan.added.length} added, ${plan.updated.length} updated, ` +
      `${plan.removals.length} parameter(s) removed, ${plan.skipped.length} skipped.`,
  );
}

async function main(): Promise<void> {
  const publicKeys = process.env.MODEL_CATALOG_PUBLIC_KEY ?? "";
  if (!publicKeys) throw new Error("MODEL_CATALOG_PUBLIC_KEY is not set");
  const document = await fetchCatalog(process.env.MODEL_CATALOG_URL || DEFAULT_URL, publicKeys);

  const { models, issues } = await loadAllModels();
  if (issues.length > 0)
    throw new Error("the current entries are not valid: run `npm run validate`");

  const plan = planParams(document, models);
  report(plan);
  if (plan.removals.length > MAX_REMOVALS) {
    throw new Error(`more than ${MAX_REMOVALS} parameters would be removed; nothing was written`);
  }
  await write(plan);
  if (process.env.GITHUB_OUTPUT) {
    await fs.appendFile(process.env.GITHUB_OUTPUT, `removals=${plan.removals.length > 0}\n`);
  }
}

main().catch((error) => {
  console.error(`Parameter sync failed: ${(error as Error).message}`);
  process.exitCode = 1;
});
