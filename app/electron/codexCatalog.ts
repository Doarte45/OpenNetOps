// The models a Codex login can use (app-server's model/list), as catalog
// entries for the model picker, and the default-model placeholder.

import { codexCliStatus } from "./codexCli";
import type { CatalogModel } from "../src/types/api";
import { getServer } from "./codexServer";

/** Placeholder id for "whatever model the Codex login defaults to". It's
 *  resolved from model/list on each turn, never sent as is: Codex would fall
 *  back to config.toml's model. Keep in sync with modelSettings.ts. */
export const CODEX_DEFAULT_MODEL_ID = "codex-default";

interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  hidden: boolean;
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
  defaultReasoningEffort: string | null;
  inputModalities: string[];
  isDefault: boolean;
}

let modelCache: { fetchedAt: number; models: CodexModel[] } | null = null;

async function listModels(force: boolean): Promise<CodexModel[]> {
  if (!force && modelCache) return modelCache.models;
  const s = await getServer();
  const models: CodexModel[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: CodexModel[]; nextCursor: string | null } = await s.request("model/list", {
      includeHidden: false,
      ...(cursor ? { cursor } : {}),
    });
    models.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  modelCache = { fetchedAt: Date.now(), models };
  return models;
}

export function toCatalogModel(m: CodexModel): CatalogModel {
  const efforts = m.supportedReasoningEfforts.map((e) => e.reasoningEffort);
  return {
    id: m.model,
    name: m.displayName,
    created: 0,
    // Codex reports the window per turn (thread/tokenUsage/updated).
    contextLength: null,
    maxOutput: null,
    reasoning: efforts.length > 0,
    reasoningEfforts: efforts.length ? efforts : null,
    reasoningDefault: m.defaultReasoningEffort,
    reasoningMandatory: !efforts.includes("none"),
    reasoningDefaultEnabled: true,
    vision: m.inputModalities.includes("image"),
    // No per-token prices: on a ChatGPT plan usage is covered by the plan.
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
  };
}

/** Models the user's Codex login can use, straight from app-server. */
export async function codexCatalog(force: boolean): Promise<{ fetchedAt: number; models: CatalogModel[] }> {
  const status = await codexCliStatus();
  if (status.state !== "ok") return { fetchedAt: 0, models: [] };
  try {
    const models = await listModels(force);
    return { fetchedAt: modelCache?.fetchedAt ?? Date.now(), models: models.map(toCatalogModel) };
  } catch (e) {
    console.warn("[codex] model/list failed:", e);
    return modelCache
      ? { fetchedAt: modelCache.fetchedAt, models: modelCache.models.map(toCatalogModel) }
      : { fetchedAt: 0, models: [] };
  }
}

/** The slug to send for `id`: the account's default model for the
 *  placeholder id. */
export async function resolveModel(id: string): Promise<string> {
  if (id !== CODEX_DEFAULT_MODEL_ID) return id;
  const models = await listModels(false);
  const def = models.find((m) => m.isDefault) ?? models[0];
  if (!def) throw new Error("Codex didn't list any models for this account.");
  return def.model;
}

/** Forget the listed models (a different executable was picked). */
export function clearModelCache(): void {
  modelCache = null;
}
