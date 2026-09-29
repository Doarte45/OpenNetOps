import { describe, expect, it } from "vitest";
import { isCatalogModel, parseCatalog } from "./modelCatalog";

function raw(overrides: Record<string, unknown> = {}) {
  return {
    id: "anthropic/claude-sonnet-5.5",
    name: "Anthropic: Claude Sonnet 5.5",
    created: 1790618686,
    context_length: 1_000_000,
    pricing: {
      prompt: "0.000002",
      completion: "0.00001",
      input_cache_read: "0.0000002",
      input_cache_write: "0.0000025",
    },
    top_provider: { context_length: 1_000_000, max_completion_tokens: 128_000 },
    supported_parameters: ["tools", "reasoning", "temperature"],
    architecture: { input_modalities: ["text", "image", "file"] },
    reasoning: {
      mandatory: true,
      supported_efforts: ["max", "xhigh", "high", "medium", "low"],
      default_effort: "high",
    },
    ...overrides,
  };
}

describe("parseCatalog", () => {
  it("maps an entry, converting per-token prices to per-million", () => {
    expect(parseCatalog({ data: [raw()] })).toEqual([
      {
        id: "anthropic/claude-sonnet-5.5",
        name: "Anthropic: Claude Sonnet 5.5",
        created: 1790618686,
        contextLength: 1_000_000,
        maxOutput: 128_000,
        reasoning: true,
        reasoningEfforts: ["max", "xhigh", "high", "medium", "low"],
        reasoningDefault: "high",
        reasoningMandatory: true,
        reasoningDefaultEnabled: null,
        vision: true,
        inputPrice: 2,
        outputPrice: 10,
        cacheReadPrice: 0.2,
        cacheWritePrice: 2.5,
      },
    ]);
  });

  it("trims float noise from prices", () => {
    const [m] = parseCatalog({ data: [raw({ pricing: { prompt: "0.0000002", completion: "0.0000006" } })] });
    expect(m.inputPrice).toBe(0.2);
    expect(m.outputPrice).toBe(0.6);
  });

  it("drops models without tool calling and :batch variants", () => {
    const models = parseCatalog({
      data: [
        raw({ id: "a/no-tools", supported_parameters: ["temperature"] }),
        raw({ id: "a/model:batch" }),
        raw({ id: "a/keep" }),
      ],
    });
    expect(models.map((m) => m.id)).toEqual(["a/keep"]);
  });

  it("reads default_enabled and tolerates a missing reasoning object", () => {
    const [on] = parseCatalog({ data: [raw({ reasoning: { mandatory: false, default_enabled: true } })] });
    expect(on).toMatchObject({ reasoningMandatory: false, reasoningDefaultEnabled: true, reasoningEfforts: null });
    const [none] = parseCatalog({ data: [raw({ reasoning: undefined })] });
    expect(none).toMatchObject({
      reasoningEfforts: null,
      reasoningDefault: null,
      reasoningMandatory: false,
      reasoningDefaultEnabled: null,
    });
  });

  it("marks models without the reasoning parameter as non-reasoning", () => {
    const [m] = parseCatalog({ data: [raw({ supported_parameters: ["tools"] })] });
    expect(m.reasoning).toBe(false);
  });

  it("marks models without image input as non-vision", () => {
    const [textOnly] = parseCatalog({ data: [raw({ architecture: { input_modalities: ["text"] } })] });
    expect(textOnly.vision).toBe(false);
    const [missing] = parseCatalog({ data: [raw({ architecture: undefined })] });
    expect(missing.vision).toBe(false);
  });

  it("nulls out negative ('varies') prices and missing limits", () => {
    const [m] = parseCatalog({
      data: [
        raw({
          pricing: { prompt: "-1", completion: "-1" },
          context_length: null,
          top_provider: { max_completion_tokens: null },
        }),
      ],
    });
    expect(m).toMatchObject({
      inputPrice: null,
      outputPrice: null,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextLength: null,
      maxOutput: null,
    });
  });

  it("falls back to the id when the name is missing and skips junk entries", () => {
    const models = parseCatalog({ data: [null, 42, { name: "no id" }, raw({ name: undefined })] });
    expect(models).toHaveLength(1);
    expect(models[0].name).toBe("anthropic/claude-sonnet-5.5");
  });

  it("returns an empty list for a malformed response", () => {
    expect(parseCatalog(null)).toEqual([]);
    expect(parseCatalog({ data: "nope" })).toEqual([]);
  });

  it("produces entries that pass the disk-cache shape check", () => {
    const [m] = parseCatalog({ data: [raw()] });
    expect(isCatalogModel(m)).toBe(true);
    expect(isCatalogModel({ ...m, contextLength: "big" })).toBe(false);
    // A cache written before `vision` existed is dropped and refetched.
    const { vision: _vision, ...withoutVision } = m;
    expect(isCatalogModel(withoutVision)).toBe(false);
  });
});
