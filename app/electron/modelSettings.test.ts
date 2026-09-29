import { describe, expect, it } from "vitest";
import { DEFAULT_FAVORITES, DEFAULT_MODEL, normalizeSettings } from "./modelSettings";

describe("normalizeSettings", () => {
  it("seeds defaults for a fresh install", () => {
    expect(normalizeSettings(null)).toEqual({
      selectedModel: DEFAULT_MODEL,
      favoriteModels: DEFAULT_FAVORITES,
      thinkingLevel: "off",
    });
  });

  it("keeps a current-shape file as is", () => {
    const file = {
      selectedModel: { id: "x/y", name: "Y", reasoning: false },
      favoriteModels: [{ id: "x/y", name: "Y", reasoning: false }],
      thinkingLevel: "high",
    };
    expect(normalizeSettings(file)).toEqual(file);
  });

  it("does not re-seed favorites the user emptied", () => {
    expect(normalizeSettings({ favoriteModels: [] }).favoriteModels).toEqual([]);
  });

  describe("legacy { selectedModelId, customModels } files", () => {
    const custom = { id: "acme/custom-1", name: "Custom One", builtin: false, reasoning: false };

    it("appends custom models to the default favorites, dropping `builtin`", () => {
      const { favoriteModels } = normalizeSettings({ customModels: [custom] });
      expect(favoriteModels).toEqual([
        ...DEFAULT_FAVORITES,
        { id: "acme/custom-1", name: "Custom One", reasoning: false },
      ]);
    });

    it("resolves a selected custom model to its record", () => {
      const s = normalizeSettings({ selectedModelId: custom.id, customModels: [custom] });
      expect(s.selectedModel).toEqual({ id: "acme/custom-1", name: "Custom One", reasoning: false });
    });

    it("keeps a selected premade id, assuming reasoning support", () => {
      const s = normalizeSettings({ selectedModelId: "moonshotai/kimi-k2.6", customModels: [] });
      expect(s.selectedModel).toEqual({
        id: "moonshotai/kimi-k2.6",
        name: "moonshotai/kimi-k2.6",
        reasoning: true,
      });
    });
  });

  it("accepts every OpenRouter effort level", () => {
    expect(normalizeSettings({ thinkingLevel: "max" }).thinkingLevel).toBe("max");
    expect(normalizeSettings({ thinkingLevel: "xhigh" }).thinkingLevel).toBe("xhigh");
  });

  it("drops invalid and duplicate favorites and bad thinking levels", () => {
    const s = normalizeSettings({
      favoriteModels: [
        { id: "a/b", name: "B", reasoning: true },
        { id: "a/b", name: "B again", reasoning: true },
        { id: "", name: "empty", reasoning: true },
        { id: "a/c", name: "C" },
      ],
      thinkingLevel: "extreme",
    });
    expect(s.favoriteModels).toEqual([{ id: "a/b", name: "B", reasoning: true }]);
    expect(s.thinkingLevel).toBe("off");
  });
});
