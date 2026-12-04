import { create } from "zustand";
import type { CatalogModel } from "../types/api";
import { DEFAULT_MODEL, type ModelOption, type ThinkingLevel } from "./models";

/** Renderer-side model selection state. Hydrated from settings.json (via the
 *  main process) on mount and persisted on every change — mirrors the
 *  hydrate/persist pattern used by chatSessionStore. The OpenRouter catalog
 *  is loaded alongside it but never persisted from here (main caches it). */
interface ModelState {
  /** Currently selected model (global, app-wide). */
  selectedModel: ModelOption;
  /** Starred models, pinned to the top of the picker. */
  favoriteModels: ModelOption[];
  /** Global reasoning effort applied to reasoning-capable models. */
  thinkingLevel: ThinkingLevel;
  /** Whether an OpenRouter API key is configured (the key itself never reaches
   *  the renderer — main only reports its presence). */
  hasApiKey: boolean;
  /** True once hydrate() has finished reading settings.json. */
  hydrated: boolean;

  /** OpenRouter's tool-capable models; empty until loaded (or if OpenRouter
   *  has never been reachable). */
  catalog: CatalogModel[];
  /** O(1) lookup index for `useCatalogInfo`. */
  catalogById: Record<string, CatalogModel>;
  /** Epoch ms of the catalog's last successful fetch; 0 if never. */
  catalogFetchedAt: number;
  catalogLoading: boolean;

  hydrate(): Promise<void>;
  loadCatalog(force?: boolean): Promise<void>;
  select(model: ModelOption): void;
  toggleFavorite(model: ModelOption): void;
  setThinkingLevel(level: ThinkingLevel): void;
  setApiKey(key: string): Promise<void>;
  clearApiKey(): Promise<void>;
}

export const useModels = create<ModelState>((set, get) => ({
  selectedModel: DEFAULT_MODEL,
  favoriteModels: [],
  thinkingLevel: "off",
  hasApiKey: false,
  hydrated: false,
  catalog: [],
  catalogById: {},
  catalogFetchedAt: 0,
  catalogLoading: false,

  async hydrate() {
    // Fetch the catalog in the background; the picker and the agent's model
    // limits pick it up whenever it lands.
    void get().loadCatalog();
    try {
      const [settings, apiKeyStatus] = await Promise.all([
        window.api.settings.get(),
        window.api.settings.getApiKeyStatus(),
      ]);
      set({
        selectedModel: settings.selectedModel ?? DEFAULT_MODEL,
        favoriteModels: settings.favoriteModels ?? [],
        thinkingLevel: settings.thinkingLevel ?? "off",
        hasApiKey: apiKeyStatus.hasKey,
        hydrated: true,
      });
    } catch (e) {
      console.warn("[models] hydrate failed:", e);
      set({ hydrated: true });
    }
  },

  async loadCatalog(force = false) {
    if (get().catalogLoading) return;
    set({ catalogLoading: true });
    try {
      const snapshot = await window.api.models.catalog(force);
      const catalogById: Record<string, CatalogModel> = {};
      for (const m of snapshot.models) catalogById[m.id] = m;
      set({ catalog: snapshot.models, catalogById, catalogFetchedAt: snapshot.fetchedAt });
    } catch (e) {
      console.warn("[models] loadCatalog failed:", e);
    } finally {
      set({ catalogLoading: false });
    }
  },

  select(model) {
    if (get().selectedModel.id === model.id) return;
    set({ selectedModel: model });
    void window.api.settings
      .setSelectedModel(model)
      .catch((e) => console.warn("[models] setSelectedModel failed:", e));
  },

  toggleFavorite(model) {
    const { favoriteModels } = get();
    const next = favoriteModels.some((m) => m.id === model.id)
      ? favoriteModels.filter((m) => m.id !== model.id)
      : [...favoriteModels, model];
    set({ favoriteModels: next });
    void window.api.settings
      .setFavoriteModels(next)
      .catch((e) => console.warn("[models] setFavoriteModels failed:", e));
  },

  setThinkingLevel(level) {
    if (get().thinkingLevel === level) return;
    set({ thinkingLevel: level });
    void window.api.settings
      .setThinkingLevel(level)
      .catch((e) => console.warn("[models] setThinkingLevel failed:", e));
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

/** Catalog entry for `id`, or null if the catalog isn't loaded / lacks it.
 *  Returns the stored object, so it's a stable zustand selector result. */
export function useCatalogInfo(id: string): CatalogModel | null {
  return useModels((s) => s.catalogById[id] ?? null);
}
