import { z } from "zod";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The catalogue version this sync understands. Any other version is refused. */
export const CATALOG_VERSION = 1;

/**
 * The lifecycle fields we import for each model from the model deprecation
 * catalogue (https://manifest.build/models/catalog.json).
 *
 * The catalogue only lists models a provider has deprecated, so every record is
 * `deprecated` or `retired`. `shutdownOn` is omitted when the catalogue has no
 * date, and its absence also clears a previously-synced date (the source wins).
 *
 * The catalogue's `replacement` is free text, not a provider-qualified model id,
 * so it is not imported: a `replacement:` line already in a model file is kept.
 */
export interface LifecycleRecord {
  provider: string;
  model: string;
  status: "deprecated" | "retired";
  shutdownOn?: string;
}

const ProviderSchema = z.object({
  slug: z.string().min(1),
  aliases: z.array(z.string().min(1)).default([]),
});

const DeprecationEntrySchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  outcome: z.enum(["fails", "redirected"]),
  shutdown_on: z.string().regex(ISO_DATE).nullable().optional(),
});

const CatalogSchema = z.object({
  version: z.number(),
  providers: z.array(z.unknown()),
  models: z.array(z.unknown()),
});

function describeZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
    .join("; ");
}

/** Today's date in UTC, as YYYY-MM-DD. */
export function todayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * A model is `retired` once calls to it no longer reach it: its shutdown date
 * has passed, or it is redirected with no date (already redirected). Otherwise
 * it is `deprecated`: announced, but still served.
 */
export function statusFor(
  outcome: "fails" | "redirected",
  shutdownOn: string | null | undefined,
  today: string,
): LifecycleRecord["status"] {
  if (shutdownOn) return shutdownOn <= today ? "retired" : "deprecated";
  return outcome === "redirected" ? "retired" : "deprecated";
}

export type LifecycleParseResult =
  | { ok: true; record: LifecycleRecord }
  | { ok: false; reason: string };

export function parseLifecycleRecord(entry: unknown, today: string): LifecycleParseResult {
  const parsed = DeprecationEntrySchema.safeParse(entry);
  if (!parsed.success) {
    return { ok: false, reason: describeZodError(parsed.error) };
  }
  const { provider, model, outcome, shutdown_on } = parsed.data;
  return {
    ok: true,
    record: {
      provider,
      model,
      status: statusFor(outcome, shutdown_on, today),
      shutdownOn: shutdown_on ?? undefined,
    },
  };
}

export function keyOf(provider: string, model: string): string {
  return `${provider}/${model}`;
}

export interface RejectedEntry {
  entry: unknown;
  reason: string;
}

export interface IndexResult {
  index: Map<string, LifecycleRecord>;
  rejected: RejectedEntry[];
}

/**
 * The names a catalogue provider is known by: its slug plus its aliases. The
 * aliases are where the catalogue maps its slugs to gateway and modelparams
 * provider ids (`moonshot-ai` → `moonshot`), so no mapping is hard-coded here.
 */
function providerNames(providers: unknown[], rejected: RejectedEntry[]): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const entry of providers) {
    const parsed = ProviderSchema.safeParse(entry);
    if (!parsed.success) {
      rejected.push({ entry, reason: describeZodError(parsed.error) });
      continue;
    }
    const { slug, aliases } = parsed.data;
    names.set(slug, [...new Set([slug, ...aliases])]);
  }
  return names;
}

/**
 * Indexes the catalogue's models under every name their provider is known by.
 * The index key is `<provider>/<model>` with the record's `provider` set to the
 * name it was indexed under.
 */
export function indexCatalog(payload: unknown, today: string = todayUtc()): IndexResult {
  const catalog = CatalogSchema.safeParse(payload);
  if (!catalog.success) {
    throw new Error(
      `deprecation catalogue has an unknown shape: ${describeZodError(catalog.error)}`,
    );
  }
  if (catalog.data.version !== CATALOG_VERSION) {
    throw new Error(
      `deprecation catalogue version ${catalog.data.version} is not supported (expected ${CATALOG_VERSION})`,
    );
  }

  const rejected: RejectedEntry[] = [];
  const names = providerNames(catalog.data.providers, rejected);
  const index = new Map<string, LifecycleRecord>();
  for (const entry of catalog.data.models) {
    const result = parseLifecycleRecord(entry, today);
    if (!result.ok) {
      rejected.push({ entry, reason: result.reason });
      continue;
    }
    const { record } = result;
    for (const provider of names.get(record.provider) ?? [record.provider]) {
      index.set(keyOf(provider, record.model), { ...record, provider });
    }
  }
  return { index, rejected };
}

const LIFECYCLE_KEYS = /^(status|replacement|shutdownOn):/;
const REPLACEMENT_LINE = /^replacement:/;

function blockFor(record: LifecycleRecord, replacementLine: string | undefined): string[] {
  const block: string[] = [`status: ${record.status}`];
  if (replacementLine) block.push(replacementLine);
  if (record.shutdownOn) block.push(`shutdownOn: ${record.shutdownOn}`);
  return block;
}

/**
 * Rewrites the top-level lifecycle block of a model YAML to match `record`,
 * preserving every other line (including comments and block scalars).
 *
 * The block is kept immediately after the top-level `model:` line, mirroring the
 * ordering produced by the original lifecycle import. An existing
 * `replacement:` line is kept, since the catalogue carries no importable one.
 */
export function applyLifecycle(text: string, record: LifecycleRecord): string {
  const lines = text.split("\n");
  if (!lines.some((line) => /^model:\s+\S+/.test(line))) return text;

  const replacementLine = lines.find((line) => REPLACEMENT_LINE.test(line));
  const kept = lines.filter((line) => !LIFECYCLE_KEYS.test(line));
  const keptModelIndex = kept.findIndex((line) => /^model:\s+\S+/.test(line));

  kept.splice(keptModelIndex + 1, 0, ...blockFor(record, replacementLine));
  return kept.join("\n");
}
