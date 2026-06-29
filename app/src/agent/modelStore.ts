import { create } from "zustand";
import { DEFAULT_MODEL_ID, PREMADE_MODELS, type ModelOption, type ThinkingLevel } from "./models";

/** Renderer-side model selection state. Hydrated from settings.json (via the
 *  main process) on mount and persisted on every change — mirrors the
 *  hydrate/persist pattern used by chatSessionStore. */
interface ModelState {
  /** Currently selected model id (global, app-wide). */
  selectedModelId: string;
  /** User-added custom models (not in PREMADE_MODELS). */
  customModels: ModelOption[];
  /** Global reasoning effort applied to reasoning-capable models. */
  thinkingLevel: ThinkingLevel;
  /** Whether an OpenRouter API key is configured (the key itself never reaches
   *  the renderer — main only reports its presence). */
  hasApiKey: boolean;
  /** True once hydrate() has finished reading settings.json. */
  hydrated: boolean;

  hydrate(): Promise<void>;
  setSelected(id: string): void;
  setThinkingLevel(level: ThinkingLevel): void;
  addCustom(model: { id: string; name: string; reasoning: boolean }): void;
  removeCustom(id: string): void;
  setApiKey(key: string): Promise<void>;
  clearApiKey(): Promise<void>;
}

export const useModels = create<ModelState>((set, get) => ({
  selectedModelId: DEFAULT_MODEL_ID,
  customModels: [],
  thinkingLevel: "off",
  hasApiKey: false,
  hydrated: false,

  async hydrate() {
    try {
      const [settings, apiKeyStatus] = await Promise.all([
        window.api.settings.get(),
        window.api.settings.getApiKeyStatus(),
      ]);
      set({
        selectedModelId: settings.selectedModelId || DEFAULT_MODEL_ID,
        customModels: settings.customModels ?? [],
        thinkingLevel: settings.thinkingLevel ?? "off",
        hasApiKey: apiKeyStatus.hasKey,
        hydrated: true,
      });
    } catch (e) {
      console.warn("[models] hydrate failed:", e);
      set({ hydrated: true });
    }
  },

  setSelected(id) {
    if (get().selectedModelId === id) return;
    set({ selectedModelId: id });
    void window.api.settings
      .setSelectedModel(id)
      .catch((e) => console.warn("[models] setSelectedModel failed:", e));
  },

  setThinkingLevel(level) {
    if (get().thinkingLevel === level) return;
    set({ thinkingLevel: level });
    void window.api.settings
      .setThinkingLevel(level)
      .catch((e) => console.warn("[models] setThinkingLevel failed:", e));
  },

  addCustom({ id, name, reasoning }) {
    const trimmedId = id.trim();
    const trimmedName = name.trim() || trimmedId;
    if (!trimmedId) return;
    const { customModels } = get();
    const next = customModels.filter((m) => m.id !== trimmedId);
    next.push({ id: trimmedId, name: trimmedName, builtin: false, reasoning });
    set({ customModels: next });
    void window.api.settings
      .setCustomModels(next)
      .catch((e) => console.warn("[models] setCustomModels failed:", e));
  },

  removeCustom(id) {
    const { customModels, selectedModelId } = get();
    const next = customModels.filter((m) => m.id !== id);
    set({
      customModels: next,
      // If the deleted model was selected, fall back to the default.
      selectedModelId: selectedModelId === id ? DEFAULT_MODEL_ID : selectedModelId,
    });
    void window.api.settings
      .setCustomModels(next)
      .catch((e) => console.warn("[models] setCustomModels failed:", e));
    if (selectedModelId === id) {
      void window.api.settings
        .setSelectedModel(DEFAULT_MODEL_ID)
        .catch((e) => console.warn("[models] setSelectedModel failed:", e));
    }
  },

  async setApiKey(key) {
    await window.api.settings.setApiKey(key);
    set({ hasApiKey: true });
  },

  async clearApiKey() {
    await window.api.settings.clearApiKey();
    set({ hasApiKey: false });
  },
}));

/** Premade + custom, in display order. */
export function availableModels(customModels: ModelOption[]): ModelOption[] {
  return [...PREMADE_MODELS, ...customModels];
}
