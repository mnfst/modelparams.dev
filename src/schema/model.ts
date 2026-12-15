import { z } from "zod";

export const AuthType = z.enum(["api_key", "subscription"]);
export type AuthType = z.infer<typeof AuthType>;

export const ApiSurface = z.enum([
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generate-content",
  "amazon-bedrock-converse",
  "google-vertex-generate-content",
  "cohere-chat",
]);
export type ApiSurface = z.infer<typeof ApiSurface>;

export const LifecycleStatus = z.enum(["active", "deprecated", "retired"]);

/** Content kinds a model reads or writes. */
export const Modality = z.enum(["text", "image", "video", "audio", "pdf"]);

/** What the model reads (`input`) and writes (`output`), as the provider documents it. */
export const Modalities = z
  .object({
    input: z.array(Modality).min(1),
    output: z.array(Modality).min(1),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const key of ["input", "output"] as const) {
      if (new Set(value[key]).size !== value[key].length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} lists a modality twice`,
        });
      }
    }
  });
export type LifecycleStatus = z.infer<typeof LifecycleStatus>;

export const ParameterType = z.enum(["boolean", "enum", "integer", "number", "string"]);
export type ParameterType = z.infer<typeof ParameterType>;

export const ParameterGroup = z.enum([
  "generation_length",
  "sampling",
  "reasoning",
  "tooling",
  "output_format",
  "observability",
  "provider_metadata",
]);
export type ParameterGroup = z.infer<typeof ParameterGroup>;

const PROVIDER_SLUG = /^[a-z0-9][a-z0-9-]*$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const MODEL_REFERENCE = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PARAM_PATH = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;
const BLOCKED_PARAM_PATHS = new Set(["stream"]);

const IsoDate = z
  .string()
  .regex(ISO_DATE, "date must use ISO YYYY-MM-DD")
  .refine(
    (value) => {
      const parsed = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
    },
    { message: "date must be a real calendar date" },
  );

export const Range = z
  .object({
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().positive().optional(),
  })
  .refine((r) => r.min === undefined || r.max === undefined || r.max >= r.min, {
    message: "range.max must be >= range.min",
  });
export type Range = z.infer<typeof Range>;

export const JsonPrimitive = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type JsonPrimitive = z.infer<typeof JsonPrimitive>;

const JsonPrimitiveArray = z.array(JsonPrimitive).min(1);

const ApplicabilityCondition = z
  .object({
    not: z.union([JsonPrimitive, JsonPrimitiveArray]),
  })
  .strict();

const ApplicabilityValue = z.union([JsonPrimitive, JsonPrimitiveArray, ApplicabilityCondition]);

export const ApplicabilityRule = z
  .record(
    z.string().regex(PARAM_PATH, "applicability keys must be provider API dot paths"),
    ApplicabilityValue,
  )
  .refine((rule) => Object.keys(rule).length > 0, {
    message: "applicability rule must contain at least one condition",
  });
export type ApplicabilityRule = z.infer<typeof ApplicabilityRule>;

const ApplicabilityRuleList = z.array(ApplicabilityRule).min(1);

export const Applicability = z
  .object({
    only: z.union([ApplicabilityRule, ApplicabilityRuleList]).optional(),
    except: z.union([ApplicabilityRule, ApplicabilityRuleList]).optional(),
  })
  .strict()
  .refine((a) => a.only !== undefined || a.except !== undefined, {
    message: "applicability must define `only`, `except`, or both",
  });
export type Applicability = z.infer<typeof Applicability>;

const baseParameterShape = {
  path: z
    .string()
    .min(1)
    .regex(PARAM_PATH, "param path must be a provider API dot path (e.g. `thinking.type`)"),
  label: z.string().min(1).max(80),
  description: z.string().min(1).max(500),
  group: ParameterGroup,
  applicability: Applicability.optional(),
};

export const BooleanParameter = z
  .object({
    ...baseParameterShape,
    type: z.literal("boolean"),
    default: z.boolean().optional(),
  })
  .strict();

export const IntegerParameter = z
  .object({
    ...baseParameterShape,
    type: z.literal("integer"),
    default: z.number().int().optional(),
    range: Range.optional(),
  })
  .strict();

export const NumberParameter = z
  .object({
    ...baseParameterShape,
    type: z.literal("number"),
    default: z.number().optional(),
    range: Range.optional(),
  })
  .strict();

export const StringParameter = z
  .object({
    ...baseParameterShape,
    type: z.literal("string"),
    default: z.string().optional(),
  })
  .strict();

export const EnumParameter = z
  .object({
    ...baseParameterShape,
    type: z.literal("enum"),
    default: JsonPrimitive.optional(),
    values: z.array(JsonPrimitive).min(1),
  })
  .strict();

export const Parameter = z
  .discriminatedUnion("type", [
    BooleanParameter,
    EnumParameter,
    IntegerParameter,
    NumberParameter,
    StringParameter,
  ])
  .superRefine((parameter, ctx) => {
    if (BLOCKED_PARAM_PATHS.has(parameter.path)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["path"],
        message: `${parameter.path} is an API-level capability, not an MPS parameter`,
      });
    }

    if (
      parameter.type === "enum" &&
      parameter.default !== undefined &&
      !parameter.values.some((value) => value === parameter.default)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["default"],
        message: "enum default must be one of values",
      });
    }
  });
export type Parameter = z.infer<typeof Parameter>;

export const Model = z
  .object({
    provider: z
      .string()
      .min(1)
      .regex(PROVIDER_SLUG, "provider must be a kebab-case slug (e.g. `anthropic`)"),
    authType: AuthType,
    /** The request/SDK surface whose parameter paths this entry documents. */
    apiSurface: ApiSurface,
    model: z
      .string()
      .min(1)
      .regex(MODEL_ID, "model must be a provider-native model id without path separators"),
    /**
     * The exact string to put in the request's own `model` field, for hosts
     * whose wire id cannot double as the catalog slug: pathed ids
     * (`accounts/fireworks/models/kimi-k3`, `openai/gpt-oss-20b`) or ids
     * wrapped in vendor and version segments
     * (`anthropic.claude-sonnet-4-5-20250929-v1:0`).
     *
     * Absent means the slug is already the wire id — send `model` as-is.
     *
     * May contain `{scope}`, a placeholder the caller replaces with a routing
     * geography (`us`, `eu`, `global`, …) before sending.
     */
    wireId: z.string().min(1).regex(/^\S+$/, "wireId must not contain whitespace").optional(),
    /**
     * Maximum context window in tokens (input and output together), as the provider documents
     * it for this host and auth type. Omitted when unknown.
     */
    contextWindow: z.number().int().positive().optional(),
    /** Input and output modalities, as the provider documents them. Omitted when unknown. */
    modalities: Modalities.optional(),
    /** Omitted when lifecycle status has not been tracked for this model. */
    status: LifecycleStatus.optional(),
    /** Provider-qualified model id suggested as the migration target. */
    replacement: z
      .string()
      .regex(MODEL_REFERENCE, "replacement must be a provider-qualified model id")
      .optional(),
    /** Provider-published shutdown date. */
    shutdownOn: IsoDate.optional(),
    params: z.array(Parameter),
  })
  .strict();
export type Model = z.infer<typeof Model>;

export const Catalog = z
  .object({
    $schema: z.string().url().optional(),
    generatedAt: z.string(),
    count: z.number().int().nonnegative(),
    models: z.array(Model),
  })
  .strict();
export type Catalog = z.infer<typeof Catalog>;

export function authSuffix(authType: AuthType): "" | "-subscription" {
  return authType === "api_key" ? "" : "-subscription";
}

export function modelId(model: Pick<Model, "provider" | "model" | "authType">): string {
  return `${model.provider}/${model.model}${authSuffix(model.authType)}`;
}
