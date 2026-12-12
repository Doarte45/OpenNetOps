// Model data for harnesses other than the one the model store has loaded, so
// the composer's model popover can browse and star another harness's models
// (and switch the thread to it) without first switching the store.

import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import type { CatalogModel } from "../types/api";
import { AGENT_HARNESSES, type AgentHarness } from "../types/harness";
import { useChatSessions } from "./chatSessionStore";
import { useCliStatus } from "./cliStatusStore";
import { useModels } from "./modelStore";
import type { ModelOption } from "./models";

export interface HarnessModels {
  favorites: ModelOption[];
  catalog: CatalogModel[];
  fetchedAt: number;
  loading: boolean;
}

const EMPTY: HarnessModels = { favorites: [], catalog: [], fetchedAt: 0, loading: false };

/** Other harnesses' favorites and catalogs, kept between openings so the
 *  popover reopens without a flash. */
const useOthers = create<{ byHarness: Partial<Record<AgentHarness, HarnessModels>> }>(() => ({
  byHarness: {},
}));

function patch(h: AgentHarness, p: Partial<HarnessModels>) {
  useOthers.setState((s) => ({ byHarness: { ...s.byHarness, [h]: { ...(s.byHarness[h] ?? EMPTY), ...p } } }));
}

/** Whether `h` can list models: pi always, a CLI harness once its install is found. */
function canList(h: AgentHarness): boolean {
  return h === "pi" || useCliStatus.getState().status[h]?.state === "ok";
}

/** (Re)load a harness's catalog: the store's own when it has `h` loaded. */
export async function loadHarnessCatalog(h: AgentHarness, force = false): Promise<void> {
  if (h === useModels.getState().harness) return useModels.getState().loadCatalog(force);
  if (useOthers.getState().byHarness[h]?.loading || !canList(h)) return;
  patch(h, { loading: true });
  try {
    const snap = await window.api.models.catalog(force, h);
    patch(h, { catalog: snap.models, fetchedAt: snap.fetchedAt });
  } catch (e) {
    console.warn(`[models] ${h} catalog failed:`, e);
  } finally {
    patch(h, { loading: false });
  }
}

/** Favorites of harnesses other than the store's: whether the cache holds
 *  the saved list yet, a count of toggles (a load started before a toggle is
 *  stale), and a queue so toggles reach settings one at a time. */
const favLoaded = new Set<AgentHarness>();
const favToggles: Partial<Record<AgentHarness, number>> = {};
const favQueue: Partial<Record<AgentHarness, Promise<void>>> = {};

/** `h`'s favorites as cached for the popover (other harnesses than the store's). */
export function cachedFavorites(h: AgentHarness): ModelOption[] {
  return useOthers.getState().byHarness[h]?.favorites ?? [];
}

/** Read `h`'s saved favorites into the cache, unless a toggle lands first. */
export async function loadHarnessFavorites(h: AgentHarness): Promise<void> {
  const toggles = favToggles[h] ?? 0;
  try {
    const saved = (await window.api.settings.get(h)).favoriteModels ?? [];
    if ((favToggles[h] ?? 0) !== toggles) return;
    favLoaded.add(h);
    patch(h, { favorites: saved });
  } catch (e) {
    console.warn(`[models] ${h} settings failed:`, e);
  }
}

const toggled = (list: ModelOption[], model: ModelOption) =>
  list.some((m) => m.id === model.id) ? list.filter((m) => m.id !== model.id) : [...list, model];

/** Star or unstar a model in `h`'s favorites. For a harness other than the
 *  store's, the change is applied to the saved list read just before writing
 *  (never to a cache that may not have loaded), one toggle at a time. */
export function toggleHarnessFavorite(h: AgentHarness, model: ModelOption): Promise<void> {
  if (h === useModels.getState().harness) {
    useModels.getState().toggleFavorite(model);
    return Promise.resolve();
  }
  favToggles[h] = (favToggles[h] ?? 0) + 1;
  // Show the star at once when the cache holds the real list.
  if (favLoaded.has(h)) patch(h, { favorites: toggled(useOthers.getState().byHarness[h]?.favorites ?? [], model) });
  const run = async () => {
    try {
      const saved = (await window.api.settings.get(h)).favoriteModels ?? [];
      const next = toggled(saved, model);
      await window.api.settings.setFavoriteModels(next, h);
      favLoaded.add(h);
      patch(h, { favorites: next });
    } catch (e) {
      console.warn("[models] setFavoriteModels failed:", e);
      void loadHarnessFavorites(h);
    }
  };
  const queued = (favQueue[h] ?? Promise.resolve()).then(run);
  favQueue[h] = queued;
  return queued;
}

/** Switching harness gives the thread a new agent, which remounts the chat
 *  panel and closes its popover. A cross-harness pick leaves this note so the
 *  new panel for that thread reopens the popover on the same tab. It is
 *  cleared by the next panel to mount, and ignored once stale (the switch
 *  never happened). */
let reopen: { sessionId: string; tab: AgentHarness; at: number } | null = null;

/** The tab a panel mounting for `sessionId` should reopen the popover on. */
export function reopenTabFor(sessionId: string | null, now = Date.now()): AgentHarness | null {
  return reopen && reopen.sessionId === sessionId && now - reopen.at < 2000 ? reopen.tab : null;
}

type SetOpen = (open: boolean | ((open: boolean) => boolean)) => void;

/** The chat panel's popover state: whether it is open, and the tab to open
 *  it on (set only when reopening after a harness switch). */
export function useAgentPickerState(): [boolean, SetOpen, AgentHarness | null] {
  // Peek in the initializer (StrictMode may run it twice); clear in an effect.
  const [state, setState] = useState(() => {
    const tab = reopenTabFor(useChatSessions.getState().activeSessionId);
    return { open: tab !== null, tab };
  });
  useEffect(() => {
    reopen = null;
  }, []);
  const setOpen = useCallback<SetOpen>(
    (v) =>
      setState((s) => {
        const open = typeof v === "function" ? v(s.open) : v;
        return { open, tab: open ? s.tab : null };
      }),
    [],
  );
  return [state.open, setOpen, state.tab];
}

/** Pick `model` for the active thread. A model from another harness is saved
 *  as that harness's selection first, then the thread switches to it; the
 *  store re-hydrates from those settings, bringing that harness's reasoning
 *  level along. The caller blocks this on a thread with messages. */
export async function pickHarnessModel(h: AgentHarness, model: ModelOption): Promise<void> {
  if (h === useModels.getState().harness) return useModels.getState().select(model);
  const sessionId = useChatSessions.getState().activeSessionId;
  if (!sessionId) return;
  try {
    await window.api.settings.setSelectedModel(model, h);
  } catch (e) {
    console.warn("[models] setSelectedModel failed:", e);
    return;
  }
  reopen = { sessionId, tab: h, at: Date.now() };
  useChatSessions.getState().setHarness(sessionId, h);
}

/** Each harness's favorites and catalog while the popover is `open`, loading
 *  the `browsing` harness's catalog when it isn't the store's. */
export function useHarnessModels(open: boolean, browsing: AgentHarness | null): (h: AgentHarness) => HarnessModels {
  const storeHarness = useModels((s) => s.harness);
  const settingsFor = useModels((s) => s.settingsFor);
  const favorites = useModels((s) => s.favoriteModels);
  const catalog = useModels((s) => s.catalog);
  const fetchedAt = useModels((s) => s.catalogFetchedAt);
  const loading = useModels((s) => s.catalogLoading);
  const others = useOthers((s) => s.byHarness);
  const browsedListable = useCliStatus(() => browsing !== null && canList(browsing));

  // Other harnesses' favorites, for the combined Favorites tab.
  useEffect(() => {
    if (!open) return;
    void loadHarnessCatalog(storeHarness);
    for (const h of AGENT_HARNESSES) {
      if (h === storeHarness) continue;
      void loadHarnessFavorites(h);
    }
  }, [open, storeHarness]);

  useEffect(() => {
    if (open && browsing && browsedListable) void loadHarnessCatalog(browsing);
  }, [open, browsing, browsedListable]);

  return (h) => {
    const cached = others[h] ?? EMPTY;
    if (h !== storeHarness) return cached;
    // Mid-switch the store still holds the previous harness's favorites, and
    // its catalog restarts empty: fall back to what was cached while browsing.
    return {
      favorites: settingsFor === h ? favorites : cached.favorites,
      catalog: catalog.length > 0 ? catalog : cached.catalog,
      fetchedAt: catalog.length > 0 ? fetchedAt : cached.fetchedAt,
      loading,
    };
  };
}
