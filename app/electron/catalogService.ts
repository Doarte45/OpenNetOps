// OpenRouter model catalog: disk-first cache + background refresh so cold
// launch never blocks on the network, while staying fresh within CATALOG_TTL_MS.

import { join } from "node:path";
import type { IpcMain } from "electron";
import type { CatalogModel } from "../src/types/api";
import { JsonStore } from "./jsonStore";
import { isCatalogModel, parseCatalog } from "./modelCatalog";

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const CATALOG_TTL_MS = 10 * 60 * 1000;

export interface CatalogSnapshot {
  /** Epoch ms of the successful fetch; 0 when no catalog was ever fetched. */
  fetchedAt: number;
  models: CatalogModel[];
}

export function createCatalogGetter(userData: string): (force: boolean) => Promise<CatalogSnapshot> {
  let cache: CatalogSnapshot | null = null;
  let refreshInFlight: Promise<CatalogSnapshot | null> | null = null;

  const store = new JsonStore<CatalogSnapshot | null>(
    join(userData, "openrouter-models.json"),
    {
      fallback: () => null,
      parse: (raw) => {
        const r = raw as Partial<CatalogSnapshot> | null;
        if (!r || typeof r.fetchedAt !== "number" || !Array.isArray(r.models)) return null;
        return { fetchedAt: r.fetchedAt, models: r.models.filter(isCatalogModel) };
      },
      onCorrupt: (e) => console.warn("[main] failed to read openrouter-models.json:", e),
    },
  );

  function fetchFromNetwork(): Promise<CatalogSnapshot | null> {
    refreshInFlight ??= (async () => {
      try {
        const res = await fetch(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`OpenRouter catalog HTTP ${res.status}`);
        const models = parseCatalog(await res.json());
        if (models.length === 0) throw new Error("OpenRouter catalog was empty");
        cache = { fetchedAt: Date.now(), models };
        await store
          .write(cache)
          .catch((e) => console.warn("[main] failed to write openrouter-models.json:", e));
        return cache;
      } catch (e) {
        console.warn("[main] models:catalog fetch failed; using cached copy:", e);
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  }

  return async function getCatalog(force: boolean): Promise<CatalogSnapshot> {
    if (!force) {
      cache ??= await store.read();
      if (cache && cache.models.length > 0) {
        if (Date.now() - cache.fetchedAt >= CATALOG_TTL_MS) void fetchFromNetwork();
        return cache;
      }
    }
    const fresh = await fetchFromNetwork();
    if (fresh) return fresh;
    cache = cache ?? (await store.read());
    return cache ?? { fetchedAt: 0, models: [] };
  };
}

export function registerCatalogIpc(ipcMain: IpcMain, userData: string): void {
  const getCatalog = createCatalogGetter(userData);
  ipcMain.handle("models:catalog", (_e, force: unknown): Promise<CatalogSnapshot> => {
    return getCatalog(force === true);
  });
}
