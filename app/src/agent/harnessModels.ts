// Model data for harnesses other than the one the model store has loaded, so
// the composer's model popover can browse and star another harness's models
// (and switch the thread to it) without first switching the store.

import { useEffect } from "react";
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

/** Star or unstar a model in `h`'s favorites. */
export function toggleHarnessFavorite(h: AgentHarness, model: ModelOption): void {
  if (h === useModels.getState().harness) return useModels.getState().toggleFavorite(model);
  const current = useOthers.getState().byHarness[h]?.favorites ?? [];
  const next = current.some((m) => m.id === model.id)
    ? current.filter((m) => m.id !== model.id)
    : [...current, model];
  patch(h, { favorites: next });
  void window.api.settings
    .setFavoriteModels(next, h)
    .catch((e) => console.warn("[models] setFavoriteModels failed:", e));
}

/** Switching harness gives the thread a new agent, which remounts the chat
 *  panel and closes its popover. A cross-harness pick leaves this note so the
 *  new panel reopens the popover on the same tab (stale after a moment, in
 *  case the switch never happened). */
let reopen: { tab: AgentHarness; at: number } | null = null;

/** The tab to reopen the popover on after a harness switch, if any; `take`
 *  consumes it. */
export function pickerReopenTab(take = false): AgentHarness | null {
  const tab = reopen && Date.now() - reopen.at < 2000 ? reopen.tab : null;
  if (take) reopen = null;
  return tab;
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
  reopen = { tab: h, at: Date.now() };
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
      window.api.settings
        .get(h)
        .then((s) => patch(h, { favorites: s.favoriteModels ?? [] }))
        .catch((e) => console.warn(`[models] ${h} settings failed:`, e));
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
