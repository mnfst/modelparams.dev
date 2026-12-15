import { describe, expect, it } from "vitest";
import {
  applyLifecycle,
  indexCatalog,
  parseLifecycleRecord,
  statusFor,
  todayUtc,
  type LifecycleRecord,
} from "../src/sync/status.js";

const SAMPLE = `# yaml-language-server: $schema=https://modelparams.dev/api/v1/schema.json
provider: anthropic
authType: api_key
apiSurface: anthropic-messages
model: claude-opus-4-1-20250805
params:
  - path: temperature
    type: number
    label: Temperature
    description: Controls randomness.
    default: 1
    group: sampling
`;

const TODAY = "2026-12-15";

function catalog(models: unknown[], providers: unknown[] = []) {
  return {
    version: 1,
    generated_at: "2026-12-09T18:59:45.803Z",
    imminent_days: 30,
    providers,
    models,
  };
}

describe("statusFor", () => {
  it("retires a model whose shutdown date has been reached", () => {
    expect(statusFor("fails", "2026-12-15", TODAY)).toBe("retired");
    expect(statusFor("fails", "2025-01-01", TODAY)).toBe("retired");
    expect(statusFor("redirected", "2026-01-01", TODAY)).toBe("retired");
  });

  it("keeps a model with a future shutdown date deprecated", () => {
    expect(statusFor("fails", "2026-12-18", TODAY)).toBe("deprecated");
    expect(statusFor("redirected", "2027-01-01", TODAY)).toBe("deprecated");
  });

  it("without a date, retires a redirected model and deprecates a failing one", () => {
    expect(statusFor("redirected", null, TODAY)).toBe("retired");
    expect(statusFor("fails", null, TODAY)).toBe("deprecated");
    expect(statusFor("fails", undefined, TODAY)).toBe("deprecated");
  });
});

describe("todayUtc", () => {
  it("formats the UTC date", () => {
    expect(todayUtc(new Date("2026-12-15T23:30:00Z"))).toBe("2026-12-15");
  });
});

describe("parseLifecycleRecord", () => {
  it("maps a catalogue entry onto the lifecycle shape", () => {
    expect(
      parseLifecycleRecord(
        {
          provider: "anthropic",
          model: "claude-opus-4-1-20250805",
          outcome: "fails",
          announced_on: "2026-05-01",
          shutdown_on: "2026-08-05",
          replacement: "Move to claude-opus-4-8.",
          url: "https://manifest.build/models/anthropic/claude-opus-4-1-20250805/",
        },
        TODAY,
      ),
    ).toEqual({
      ok: true,
      record: {
        provider: "anthropic",
        model: "claude-opus-4-1-20250805",
        status: "retired",
        shutdownOn: "2026-08-05",
      },
    });
  });

  it("omits shutdownOn when the date is null", () => {
    const result = parseLifecycleRecord(
      { provider: "xai", model: "grok-4.5", outcome: "fails", shutdown_on: null },
      TODAY,
    );
    expect(result).toEqual({
      ok: true,
      record: { provider: "xai", model: "grok-4.5", status: "deprecated", shutdownOn: undefined },
    });
  });

  it("rejects malformed entries and unknown outcomes", () => {
    expect(parseLifecycleRecord({ provider: "anthropic" }, TODAY).ok).toBe(false);
    const sunset = parseLifecycleRecord(
      { provider: "openai", model: "gpt-4", outcome: "sunset" },
      TODAY,
    );
    expect(sunset.ok).toBe(false);
    expect(!sunset.ok && sunset.reason).toContain("outcome");
  });

  it("rejects the legacy status-only shape", () => {
    expect(
      parseLifecycleRecord({ provider: "openai", model: "gpt-4", status: "retired" }, TODAY).ok,
    ).toBe(false);
  });
});

describe("indexCatalog", () => {
  it("indexes each model under its provider slug and every alias", () => {
    const { index, rejected } = indexCatalog(
      catalog(
        [
          {
            provider: "moonshot-ai",
            model: "kimi-k3",
            outcome: "fails",
            shutdown_on: "2026-12-18",
          },
        ],
        [{ slug: "moonshot-ai", name: "Moonshot AI", aliases: ["moonshot"], url: "https://x" }],
      ),
      TODAY,
    );
    expect(rejected).toEqual([]);
    expect(index.get("moonshot/kimi-k3")).toEqual({
      provider: "moonshot",
      model: "kimi-k3",
      status: "deprecated",
      shutdownOn: "2026-12-18",
    });
    expect(index.get("moonshot-ai/kimi-k3")?.provider).toBe("moonshot-ai");
  });

  it("falls back to the bare slug for a provider missing from the providers list", () => {
    const { index } = indexCatalog(
      catalog([{ provider: "cohere", model: "command-r", outcome: "fails", shutdown_on: null }]),
      TODAY,
    );
    expect(index.get("cohere/command-r")?.status).toBe("deprecated");
  });

  it("defaults missing aliases to none", () => {
    const { index } = indexCatalog(
      catalog(
        [{ provider: "nvidia", model: "old", outcome: "redirected", shutdown_on: null }],
        [{ slug: "nvidia" }],
      ),
      TODAY,
    );
    expect([...index.keys()]).toEqual(["nvidia/old"]);
  });

  it("reports malformed models and providers", () => {
    const { index, rejected } = indexCatalog(
      catalog(
        [{ provider: "xai", model: "grok-4.5", outcome: "fails" }, { junk: true }],
        [{ aliases: ["x"] }],
      ),
      TODAY,
    );
    expect(index.size).toBe(1);
    expect(rejected).toHaveLength(2);
    expect(rejected.map((r) => r.reason).join(" ")).toContain("slug");
  });

  it("refuses an unsupported catalogue version", () => {
    expect(() => indexCatalog({ ...catalog([]), version: 2 }, TODAY)).toThrow(/version 2/);
  });

  it("refuses a payload without providers or models", () => {
    expect(() => indexCatalog({ version: 1, models: [] }, TODAY)).toThrow(/unknown shape/);
    expect(() => indexCatalog([], TODAY)).toThrow(/unknown shape/);
  });

  it("uses today's UTC date by default", () => {
    const { index } = indexCatalog(
      catalog([{ provider: "a", model: "m", outcome: "fails", shutdown_on: "2000-01-01" }]),
    );
    expect(index.get("a/m")?.status).toBe("retired");
  });
});

describe("applyLifecycle", () => {
  const retired: LifecycleRecord = {
    provider: "anthropic",
    model: "claude-opus-4-1-20250805",
    status: "retired",
    shutdownOn: "2026-08-05",
  };

  it("inserts the lifecycle block after the model line", () => {
    const result = applyLifecycle(SAMPLE, retired);
    expect(result).toContain(
      [
        "model: claude-opus-4-1-20250805",
        "status: retired",
        "shutdownOn: 2026-08-05",
        "params:",
      ].join("\n"),
    );
    expect(result).toContain("# yaml-language-server:");
  });

  it("is idempotent", () => {
    const once = applyLifecycle(SAMPLE, retired);
    expect(applyLifecycle(once, retired)).toBe(once);
  });

  it("replaces a stale block and drops a date the source no longer provides", () => {
    const stale = applyLifecycle(SAMPLE, retired);
    const deprecated: LifecycleRecord = {
      provider: "anthropic",
      model: "claude-opus-4-1-20250805",
      status: "deprecated",
    };
    const result = applyLifecycle(stale, deprecated);
    expect(result).toContain("status: deprecated\nparams:");
    expect(result).not.toContain("shutdownOn:");
  });

  it("keeps an existing replacement line in place", () => {
    const curated = SAMPLE.replace(
      "model: claude-opus-4-1-20250805\n",
      "model: claude-opus-4-1-20250805\nstatus: deprecated\nreplacement: anthropic/claude-opus-4-8\nshutdownOn: 2026-09-01\n",
    );
    const result = applyLifecycle(curated, retired);
    expect(result).toContain(
      [
        "status: retired",
        "replacement: anthropic/claude-opus-4-8",
        "shutdownOn: 2026-08-05",
        "params:",
      ].join("\n"),
    );
    expect(applyLifecycle(result, retired)).toBe(result);
  });

  it("leaves text without a model line unchanged", () => {
    const noModel = "provider: anthropic\nparams: []\n";
    expect(applyLifecycle(noModel, retired)).toBe(noModel);
  });
});
