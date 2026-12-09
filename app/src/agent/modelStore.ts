import { create } from "zustand";
import type { AgentHarness, CatalogModel } from "../types/api";
import { DEFAULT_MODEL, type ModelOption, type ThinkingLevel } from "./models";

/** Renderer-side model selection state. Hydrated from settings.json (via the
 *  main process) on mount and persisted on every change — mirrors the
 *  hydrate/persist pattern used by chatSessionStore. The OpenRouter catalog
 *  is loaded alongside it but never persisted from here (main caches it). */
interface ModelState {
  /** Harness whose settings and catalog are loaded: the active thread's.
   *  Each harness has its own selection, favorites and reasoning level. */
  harness: AgentHarness;
  /** Currently selected model for `harness`. */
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
  /** Harness whose settings selectedModel / favoriteModels / thinkingLevel
   *  hold. Lags `harness` while a switch is loading (null until the first
   *  load); writes are ignored and the agent isn't reconfigured until they
   *  match, so one harness's model never leaks into the other's. */
  settingsFor: AgentHarness | null;

  /** OpenRouter's tool-capable models; empty until loaded (or if OpenRouter
   *  has never been reachable). */
  catalog: CatalogModel[];
  /** O(1) lookup index for `useCatalogInfo`. */
  catalogById: Record<string, CatalogModel>;
  /** Epoch ms of the catalog's last successful fetch; 0 if never. */
  catalogFetchedAt: number;
  catalogLoading: boolean;

  hydrate(): Promise<void>;
  /** Switch to another harness's settings and catalog (no-op if current). */
  setHarness(harness: AgentHarness): Promise<void>;
  loadCatalog(force?: boolean): Promise<void>;
  select(model: ModelOption): void;
  toggleFavorite(model: ModelOption): void;
  setThinkingLevel(level: ThinkingLevel): void;
  setApiKey(key: string): Promise<void>;
  clearApiKey(): Promise<void>;
}

export const useModels = create<ModelState>((set, get) => ({
  harness: "pi",
  selectedModel: DEFAULT_MODEL,
  favoriteModels: [],
  thinkingLevel: "off",
  hasApiKey: false,
  hydrated: false,
  settingsFor: null,
  catalog: [],
  catalogById: {},
  catalogFetchedAt: 0,
  catalogLoading: false,

  async hydrate() {
    // Fetch the catalog in the background; the picker and the agent's model
    // limits pick it up whenever it lands.
    void get().loadCatalog();
    const harness = get().harness;
    try {
      const [settings, apiKeyStatus] = await Promise.all([
        window.api.settings.get(harness),
        window.api.settings.getApiKeyStatus(),
      ]);
      // The active thread may have switched harness meanwhile.
      if (get().harness !== harness) return;
      set({
        selectedModel: settings.selectedModel ?? DEFAULT_MODEL,
        favoriteModels: settings.favoriteModels ?? [],
        thinkingLevel: settings.thinkingLevel ?? "off",
        hasApiKey: apiKeyStatus.hasKey,
        hydrated: true,
        settingsFor: harness,
      });
    } catch (e) {
      console.warn("[models] hydrate failed:", e);
      set({ hydrated: true });
    }
  },

  async setHarness(harness) {
    if (get().harness === harness) return;
    set({ harness, catalog: [], catalogFetchedAt: 0, catalogLoading: false });
    await get().hydrate();
  },

  async loadCatalog(force = false) {
    if (get().catalogLoading) return;
    const harness = get().harness;
    set({ catalogLoading: true });
    try {
      const snapshot = await window.api.models.catalog(force, harness);
      if (get().harness !== harness) return;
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
    if (get().settingsFor !== get().harness) return;
    if (get().selectedModel.id === model.id) return;
    set({ selectedModel: model });
    void window.api.settings
      .setSelectedModel(model, get().harness)
      .catch((e) => console.warn("[models] setSelectedModel failed:", e));
  },

  toggleFavorite(model) {
    if (get().settingsFor !== get().harness) return;
    const { favoriteModels } = get();
    const next = favoriteModels.some((m) => m.id === model.id)
      ? favoriteModels.filter((m) => m.id !== model.id)
      : [...favoriteModels, model];
    set({ favoriteModels: next });
    void window.api.settings
      .setFavoriteModels(next, get().harness)
      .catch((e) => console.warn("[models] setFavoriteModels failed:", e));
  },

  setThinkingLevel(level) {
    if (get().settingsFor !== get().harness) return;
    if (get().thinkingLevel === level) return;
    set({ thinkingLevel: level });
    void window.api.settings
      .setThinkingLevel(level, get().harness)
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
