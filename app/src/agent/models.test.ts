import { describe, expect, it } from "vitest";
import { getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import type { CatalogModel } from "../types/api";
import {
  buildModel,
  displayName,
  effectiveThinkingLevel,
  formatPrice,
  formatTokens,
  isNewModel,
  MAX_OUTPUT_TOKENS,
  reasoningSummary,
  reasoningSupport,
  searchModels,
  vendorOf,
  type ThinkingLevel,
} from "./models";

function cat(id: string, name: string, created: number, extra: Partial<CatalogModel> = {}): CatalogModel {
  return {
    id,
    name,
    created,
    contextLength: 200_000,
    maxOutput: 64_000,
    reasoning: true,
    reasoningEfforts: null,
    reasoningDefault: null,
    reasoningMandatory: false,
    reasoningDefaultEnabled: null,
    inputPrice: 1,
    outputPrice: 5,
    ...extra,
  };
}

const catalog = [
  cat("anthropic/claude-haiku-4.5", "Anthropic: Claude Haiku 4.5", 100),
  cat("~anthropic/claude-opus-latest", "Anthropic: Claude Opus Latest", 300),
  cat("openai/gpt-5.6-sol", "OpenAI: GPT-5.6 Sol", 200),
];

describe("searchModels", () => {
  const favorites = [{ id: "~anthropic/claude-opus-latest", name: "Claude Opus Latest", reasoning: true }];

  it("pins favorites and lists the rest newest first", () => {
    const { favorites: fav, others } = searchModels("", favorites, catalog);
    expect(fav.map((r) => r.option.id)).toEqual(["~anthropic/claude-opus-latest"]);
    expect(others.map((r) => r.option.id)).toEqual(["openai/gpt-5.6-sol", "anthropic/claude-haiku-4.5"]);
  });

  it("matches every term against id and display name, case-insensitively", () => {
    expect(searchModels("ANTHROPIC haiku", favorites, catalog).others.map((r) => r.option.id)).toEqual([
      "anthropic/claude-haiku-4.5",
    ]);
    expect(searchModels("sol", favorites, catalog).others.map((r) => r.option.id)).toEqual([
      "openai/gpt-5.6-sol",
    ]);
    expect(searchModels("opus", favorites, catalog).favorites).toHaveLength(1);
    expect(searchModels("opus", favorites, catalog).others).toHaveLength(0);
  });

  it("still lists favorites the catalog doesn't know about", () => {
    const offline = searchModels("", [{ id: "x/y", name: "Y", reasoning: false }], []);
    expect(offline.favorites).toEqual([{ option: { id: "x/y", name: "Y", reasoning: false }, info: null }]);
  });
});

describe("buildModel", () => {
  const option = { id: "anthropic/claude-haiku-4.5", name: "Stored Name", reasoning: false };

  it("uses the catalog's limits, pricing, reasoning flag and name", () => {
    const m = buildModel(option, { ...catalog[0], maxOutput: 8_192 }, "http://sidecar/v1");
    expect(m).toMatchObject({
      id: "anthropic/claude-haiku-4.5",
      name: "Claude Haiku 4.5",
      baseUrl: "http://sidecar/v1",
      reasoning: true,
      contextWindow: 200_000,
      maxTokens: 8_192,
    });
    expect(m.cost).toMatchObject({ input: 1, output: 5 });
  });

  it("caps the requested output tokens", () => {
    const m = buildModel(option, { ...catalog[0], maxOutput: 943_718 }, "u");
    expect(m.maxTokens).toBe(MAX_OUTPUT_TOKENS);
  });

  it("falls back to the stored option when the catalog isn't loaded", () => {
    const m = buildModel(option, null, "u");
    expect(m).toMatchObject({ name: "Stored Name", reasoning: false, contextWindow: 128_000 });
    expect(m.maxTokens).toBeLessThanOrEqual(MAX_OUTPUT_TOKENS);
  });
});

// Reasoning shapes taken from the live OpenRouter catalog.
const opus = cat("~anthropic/claude-opus-latest", "Anthropic: Claude Opus Latest", 1, {
  reasoningEfforts: ["max", "xhigh", "high", "medium", "low"],
  reasoningDefault: "high",
  reasoningMandatory: true,
});
const gptMini = cat("~openai/gpt-mini-latest", "OpenAI: GPT Mini Latest", 1, {
  reasoningEfforts: ["xhigh", "high", "medium", "low", "none"],
  reasoningDefault: "medium",
  reasoningDefaultEnabled: false,
});
const kimi = cat("~moonshotai/kimi-latest", "MoonshotAI: Kimi Latest", 1, {
  reasoningEfforts: ["max", "high", "low"],
  reasoningDefault: "max",
  reasoningDefaultEnabled: true,
});
const offByDefault = cat("acme/off-by-default", "Acme: Off", 1, {
  reasoningEfforts: ["high", "low"],
  reasoningDefaultEnabled: false,
});
const unlisted = cat("acme/unlisted", "Acme: Unlisted", 1);
const optionOf = (m: CatalogModel) => ({ id: m.id, name: m.name, reasoning: m.reasoning });
const supportOf = (m: CatalogModel) => reasoningSupport(optionOf(m), m);

describe("reasoningSupport", () => {
  it("offers only the listed efforts, without off, for mandatory models", () => {
    expect(supportOf(opus)).toEqual({
      levels: ["low", "medium", "high", "xhigh", "max"],
      listed: true,
      defaultLevel: "high",
      offByNone: false,
    });
  });

  it("turns reasoning off with effort none when the model lists it", () => {
    expect(supportOf(gptMini)).toEqual({
      levels: ["off", "low", "medium", "high", "xhigh"],
      listed: true,
      defaultLevel: "medium",
      offByNone: true,
    });
  });

  it("hides off for models that reason by default and can't be told not to", () => {
    expect(supportOf(kimi).levels).toEqual(["low", "high", "max"]);
  });

  it("offers off by omission for models that only reason when asked", () => {
    const s = supportOf(offByDefault);
    expect(s.levels).toEqual(["off", "low", "high"]);
    expect(s.offByNone).toBe(false);
  });

  it("falls back to generic levels when OpenRouter doesn't list any", () => {
    expect(supportOf(unlisted)).toMatchObject({ levels: ["off", "low", "medium", "high"], listed: false });
    expect(supportOf(cat("a/b", "B", 1, { reasoningMandatory: true })).levels).toEqual(["low", "medium", "high"]);
    // Catalog not loaded yet: trust the stored flag.
    expect(reasoningSupport({ id: "x/y", name: "Y", reasoning: true }, null).levels).toEqual([
      "off", "low", "medium", "high",
    ]);
  });

  it("reports nothing for models without reasoning", () => {
    expect(supportOf(cat("a/b", "B", 1, { reasoning: false })).levels).toEqual([]);
  });

  it("maps a 'none' default to off", () => {
    expect(supportOf(cat("a/b", "B", 1, { reasoningEfforts: ["high", "low", "none"], reasoningDefault: "none" })).defaultLevel).toBe("off");
  });
});

describe("effectiveThinkingLevel", () => {
  it("keeps a supported preference", () => {
    expect(effectiveThinkingLevel("xhigh", supportOf(opus))).toBe("xhigh");
  });

  it("moves an unsupported preference to the nearest stronger level", () => {
    expect(effectiveThinkingLevel("medium", supportOf(kimi))).toBe("high");
    expect(effectiveThinkingLevel("off", supportOf(opus))).toBe("low");
  });

  it("falls back to a weaker level when nothing stronger exists", () => {
    expect(effectiveThinkingLevel("max", supportOf(gptMini))).toBe("xhigh");
  });

  it("is off for models without reasoning", () => {
    expect(effectiveThinkingLevel("high", supportOf(cat("a/b", "B", 1, { reasoning: false })))).toBe("off");
  });
});

describe("reasoningSummary", () => {
  it("describes the range and whether reasoning can be turned off", () => {
    expect(reasoningSummary(supportOf(opus))).toBe("reasoning low–max (always on)");
    expect(reasoningSummary(supportOf(gptMini))).toBe("reasoning low–xhigh");
    expect(reasoningSummary(supportOf(unlisted))).toBe("reasoning");
    expect(reasoningSummary(supportOf(cat("a/b", "B", 1, { reasoning: false })))).toBeNull();
  });
});

/** The request body pi would send for `level`, captured via onPayload and
 *  aborted before anything goes over the network. */
async function payloadFor(model: Model<any>, level: ThinkingLevel): Promise<Record<string, any>> {
  let captured: Record<string, any> | undefined;
  const stream = streamSimple(
    model,
    { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
    {
      apiKey: "test",
      // Mirrors pi-agent-core: "off" is passed as no reasoning option.
      reasoning: level === "off" ? undefined : level,
      onPayload: (params: unknown) => {
        captured = params as Record<string, any>;
        throw new Error("captured");
      },
    },
  );
  for await (const _event of stream) {
    // drain until the aborted request ends the stream
  }
  if (!captured) throw new Error("no payload captured");
  return captured;
}

describe("buildModel reasoning wiring (through pi)", () => {
  const build = (m: CatalogModel) => buildModel(optionOf(m), m, "http://127.0.0.1:1/v1");

  it("exposes exactly the supported efforts to pi", () => {
    const efforts = (levels: string[]) => levels.filter((l) => l !== "off");
    for (const m of [opus, gptMini, kimi, offByDefault, unlisted]) {
      expect(efforts(getSupportedThinkingLevels(build(m)))).toEqual(efforts(supportOf(m).levels));
    }
  });

  it("sends listed efforts as-is, including max and xhigh", async () => {
    expect((await payloadFor(build(opus), "max")).reasoning).toEqual({ effort: "max" });
    expect((await payloadFor(build(opus), "xhigh")).reasoning).toEqual({ effort: "xhigh" });
  });

  it("sends effort none for off when the model lists it, and nothing otherwise", async () => {
    expect((await payloadFor(build(gptMini), "off")).reasoning).toEqual({ effort: "none" });
    expect((await payloadFor(build(offByDefault), "off")).reasoning).toBeUndefined();
  });

  it("never sends reasoning for models without it", async () => {
    const plain = build(cat("a/b", "B", 1, { reasoning: false }));
    expect((await payloadFor(plain, "high")).reasoning).toBeUndefined();
  });
});

describe("formatting helpers", () => {
  it("strips the vendor prefix from display names", () => {
    expect(displayName("Anthropic: Claude Opus Latest")).toBe("Claude Opus Latest");
    expect(displayName("No Prefix")).toBe("No Prefix");
  });

  it("extracts the vendor, ignoring the alias tilde", () => {
    expect(vendorOf("~anthropic/claude-opus-latest")).toBe("anthropic");
    expect(vendorOf("openai/gpt-5.6-sol")).toBe("openai");
  });

  it("formats token counts and prices compactly", () => {
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(1_310_720)).toBe("1.3M");
    expect(formatTokens(200_000)).toBe("200K");
    expect(formatPrice(2)).toBe("$2");
    expect(formatPrice(0.075)).toBe("$0.075");
    expect(formatPrice(0)).toBe("free");
  });

  it("flags models listed in the last two weeks as new", () => {
    const now = 1_790_000_000_000;
    expect(isNewModel(cat("a/b", "B", now / 1000 - 3 * 86400), now)).toBe(true);
    expect(isNewModel(cat("a/b", "B", now / 1000 - 30 * 86400), now)).toBe(false);
    expect(isNewModel(cat("a/b", "B", 0), now)).toBe(false);
  });
});
