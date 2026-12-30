import yaml from "js-yaml";
import { authSuffix, type Model, type Parameter } from "../schema/model.js";

const HEADER = "# yaml-language-server: $schema=https://modelparams.dev/api/v1/schema.json\n";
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
];

function ordered(value: object, keys: readonly string[]): Record<string, unknown> {
  const source = value as Record<string, unknown>;
  return Object.fromEntries(
    keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  );
}

/** The files either keep a text on one line or fold it at 100 columns. */
const WIDTHS = [-1, 100];

function dump(value: unknown, lineWidth = WIDTHS[0]): string {
  return yaml.dump(value, { lineWidth, noRefs: true, quotingType: '"', schema: yaml.JSON_SCHEMA });
}

/** `<provider>/<model>.yaml`, or `<model>-subscription.yaml` for a plan entry. */
export function entryFile(entry: Pick<Model, "provider" | "model" | "authType">): string {
  return `${entry.provider}/${entry.model}${authSuffix(entry.authType)}.yaml`;
}

/** The `params:` block of an entry, in the key order the files use. */
export function paramsYaml(params: readonly Parameter[], lineWidth?: number): string {
  const list = params.map((param) => {
    const out = ordered(param, PARAM_KEYS);
    if ("range" in param && param.range) out.range = ordered(param.range, ["min", "max", "step"]);
    if (param.applicability) out.applicability = ordered(param.applicability, ["only", "except"]);
    return out;
  });
  return dump({ params: list }, lineWidth);
}

/** The full text of a new entry. */
export function entryYaml(entry: Model): string {
  const head = ordered(entry, ["provider", "authType", "apiSurface", "model", "wireId"]);
  return HEADER + dump(head) + paramsYaml(entry.params);
}

/**
 * Replaces the `params:` block of `current`, which closes every file. The lines
 * above it stay as they are, and so does the way the file folds its texts.
 */
export function replaceParams(text: string, current: Model, params: readonly Parameter[]): string {
  const start = text.search(/^params:/m);
  if (start === -1) throw new Error("the entry has no params block");
  if (/^[A-Za-z]/m.test(text.slice(start + "params:".length))) {
    throw new Error("the params block is not the last one of the entry");
  }
  const lineWidth = WIDTHS.find((w) => paramsYaml(current.params, w) === text.slice(start));
  return text.slice(0, start) + paramsYaml(params, lineWidth);
}
