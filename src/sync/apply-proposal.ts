import fs from "node:fs/promises";
import path from "node:path";
import { MODELS_DIR } from "../data/paths.js";
import { Proposal, applyProposal, proposalLabels } from "./proposal.js";

/**
 * `npm run proposal:apply -- <proposal.json> [--out <dir>]`
 *
 * Validates a catalog proposal, writes its entries under `models/`, and, with
 * `--out`, leaves the pull request's title, body, branch and labels in that
 * directory for the workflow to read. Exits non-zero, writing nothing, when
 * the proposal is malformed or would overwrite or misplace a file.
 */
async function main(): Promise<void> {
  const [file] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!file) throw new Error("usage: apply-proposal <proposal.json> [--out <dir>]");
  const parsed = Proposal.safeParse(JSON.parse(await fs.readFile(file, "utf8")));
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (i) => `${i.path.join(".") || "proposal"}: ${i.message}`,
    );
    throw new Error(`Invalid proposal:\n  ${issues.join("\n  ")}`);
  }
  const proposal = parsed.data;
  const result = await applyProposal(proposal, MODELS_DIR);
  console.log(
    `Proposal ${proposal.id} (${proposal.kind}): ${result.written.length} written, ` +
      `${result.unchanged.length} unchanged`,
  );
  for (const f of result.written) console.log(`  wrote models/${f}`);
  const outIndex = process.argv.indexOf("--out");
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : undefined;
  if (out) await writeOutputs(out, proposal, result.written);
}

async function writeOutputs(dir: string, p: Proposal, written: string[]): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const files: Record<string, string> = {
    "title.txt": p.title,
    "body.md": p.body,
    "branch.txt": `automation/catalog-proposal/${p.id}`,
    "labels.txt": proposalLabels(p).join("\n"),
    "allow-removal.txt": String(p.allowParamRemoval),
    "written.txt": written.map((f) => path.join("models", f)).join("\n"),
  };
  for (const [name, text] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), `${text}\n`, "utf8");
  }
}

main().catch((error) => {
  console.error(`Catalog proposal refused: ${(error as Error).message}`);
  process.exitCode = 1;
});
