import { z } from "zod";
import { findRemovedParams, type ParamRemoval } from "../data/removals.js";
import { Model, modelId, type Parameter } from "../schema/model.js";

/** The catalog version this sync understands. Any other version is refused. */
export const CATALOG_SCHEMA_VERSION = 1;

/** Above this many removed parameters, a sync looks like a broken catalog and is refused. */
export const MAX_REMOVALS = 10;

const CatalogModel = z.object({
  provider: z.string().min(1),
  auth_type: z.string(),
  id: z.string().min(1),
  /** What a request carries as `model`, when it is not `id`. */
  wire_id: z.string().min(1).nullish(),
  status: z.string(),
  api_surface: z.string().nullish(),
  params: z.array(z.unknown()).nullish(),
});
type CatalogModel = z.infer<typeof CatalogModel>;

const CatalogDocument = z.object({
  schema_version: z.literal(CATALOG_SCHEMA_VERSION),
  providers: z.array(z.object({ id: z.string().min(1), aliases: z.array(z.string()).default([]) })),
  models: z.array(CatalogModel),
});

export interface SkippedModel {
  model: string;
  reason: string;
}

export interface ParamsPlan {
  /** Entries this repo does not have yet. */
  added: Model[];
  /** Existing entries and the parameters they should have; every other field stays. */
  updated: Array<{ entry: Model; params: Parameter[] }>;
  removals: ParamRemoval[];
  skipped: SkippedModel[];
}

/** A parameter list as text, whatever the order of its parameters and of their keys. */
function fingerprint(params: readonly Parameter[]): string {
  const sorted = [...params].sort((a, b) => (a.path < b.path ? -1 : 1));
  return JSON.stringify(sorted, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/** Maps a catalog provider to the folder it has here, through its id then its aliases. */
function providerFolders(
  providers: z.infer<typeof CatalogDocument>["providers"],
  folders: ReadonlySet<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const { id, aliases } of providers) {
    const names = [id, ...aliases].map((name) => name.toLowerCase().replace(/[ .]/g, "-"));
    const folder = names.find((name) => folders.has(name));
    if (folder) out.set(id, folder);
  }
  return out;
}

/** The entry a catalog model describes. An `org/model` id is named `model`, and kept as `wireId`. */
function toEntry(model: CatalogModel, provider: string): z.SafeParseReturnType<unknown, Model> {
  const slug = model.id.split("/").at(-1);
  const wireId = model.wire_id ?? model.id;
  return Model.safeParse({
    provider,
    authType: model.auth_type,
    apiSurface: model.api_surface,
    model: slug,
    ...(slug === wireId ? {} : { wireId }),
    params: model.params,
  });
}

function describe(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`).join("; ");
}

/**
 * Compares the catalog's parameters with this repo's entries. A model without
 * parameters in the catalog, or one the catalog no longer offers, is left alone.
 */
export function planParams(document: unknown, entries: readonly Model[]): ParamsPlan {
  const parsed = CatalogDocument.safeParse(document);
  if (!parsed.success) throw new Error(`unknown catalog shape: ${describe(parsed.error)}`);

  const folders = providerFolders(parsed.data.providers, new Set(entries.map((e) => e.provider)));
  const plan: ParamsPlan = { added: [], updated: [], removals: [], skipped: [] };
  const taken = new Set(entries.map(modelId));

  for (const model of parsed.data.models) {
    const provider = folders.get(model.provider);
    if (!provider || model.status !== "active" || !model.params?.length) continue;
    const skip = (reason: string) =>
      plan.skipped.push({ model: `${provider}/${model.id} (${model.auth_type})`, reason });

    const candidate = toEntry(model, provider);
    if (!candidate.success) {
      skip(describe(candidate.error));
      continue;
    }
    const next = candidate.data;
    const siblings = entries.filter((e) => e.provider === provider && e.authType === next.authType);
    const current =
      siblings.find((e) => e.wireId === (next.wireId ?? model.id)) ??
      siblings.find((e) => e.model === model.id);
    if (!current) {
      if (taken.has(modelId(next))) skip("another entry already uses this name");
      else plan.added.push(next);
      taken.add(modelId(next));
    } else if (current.apiSurface !== next.apiSurface) {
      skip(`documented for ${current.apiSurface}, the catalog has ${next.apiSurface}`);
    } else if (fingerprint(current.params) !== fingerprint(next.params)) {
      plan.updated.push({ entry: current, params: next.params });
    }
  }
  plan.removals = findRemovedParams(
    [...entries],
    plan.updated.map(({ entry, params }) => ({ ...entry, params })),
  );
  return plan;
}
