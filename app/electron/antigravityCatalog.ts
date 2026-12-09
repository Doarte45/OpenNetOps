// The models an Antigravity login can use (read from a new session's config
// options), as catalog entries for the model picker, and the mapping of our
// model and thinking-level settings onto a session.

import { agyCli } from "./antigravityCli";
import { paths } from "./antigravityProfile";
import { getServer, type AcpServer } from "./antigravityServer";
import type { CliSessionConfig as SessionConfig } from "../src/types/api";
import { AGY_DEFAULT_MODEL_ID } from "./antigravityTypes";
import type { CatalogModel } from "../src/types/api";
import type { ThinkingLevel } from "../src/types/api";

/** Reasoning levels agy offers (its `thought_level` config option), in order. */
const AGY_LEVELS = ["low", "medium", "high", "xhigh"] as const;

export interface NewSessionResult {
  sessionId: string;
  models?: { availableModels?: Array<{ modelId: string; name: string }>; currentModelId?: string };
  configOptions?: Array<{
    id: string;
    currentValue?: string;
    options?: Array<{ value: string; name: string }>;
  }>;
}

/** agy's models, grouped the way its `model` config option groups them:
 *  one family ("gemini-3.8-flash") with the reasoning levels its
 *  "<family>-<level>" model ids show. */
export interface AgyFamily {
  id: string;
  name: string;
  levels: string[];
}

export interface AgyCatalog {
  families: AgyFamily[];
  /** agy's own default family and level for a new session. */
  defaultFamily: string | null;
  defaultLevel: string | null;
}

export function catalogFromSession(r: NewSessionResult): AgyCatalog {
  const modelOpt = r.configOptions?.find((o) => o.id === "model");
  const levelOpt = r.configOptions?.find((o) => o.id === "thought_level");
  const ids = (r.models?.availableModels ?? []).map((m) => m.modelId);
  const families = (modelOpt?.options ?? []).map((o) => ({
    id: o.value,
    name: o.name,
    levels: AGY_LEVELS.filter((l) => ids.includes(`${o.value}-${l}`)),
  }));
  return {
    families,
    defaultFamily: modelOpt?.currentValue ?? families[0]?.id ?? null,
    defaultLevel: levelOpt?.currentValue ?? null,
  };
}

export function toCatalogModel(f: AgyFamily, defaultLevel: string | null): CatalogModel {
  const reasoning = f.levels.length > 0;
  return {
    id: f.id,
    name: f.name,
    created: 0,
    // agy reports the window per session (usage_update).
    contextLength: null,
    maxOutput: null,
    reasoning,
    reasoningEfforts: reasoning ? [...f.levels] : null,
    reasoningDefault: reasoning ? (defaultLevel && f.levels.includes(defaultLevel) ? defaultLevel : f.levels.at(-1)!) : null,
    // agy has no "off" level.
    reasoningMandatory: reasoning,
    reasoningDefaultEnabled: reasoning,
    // ACP advertises image input for the agent as a whole; GPT-OSS is
    // text-only.
    vision: !f.id.startsWith("gpt-oss"),
    // No per-token prices: usage is covered by the Google plan.
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
  };
}

/** Our thinking level → agy's thought_level for a family, or null when the
 *  family has no levels. Levels the family lacks fall back to the closest. */
export function levelFor(level: ThinkingLevel, levels: string[]): string | null {
  if (levels.length === 0) return null;
  const want = level === "max" ? "xhigh" : level === "off" || level === "minimal" ? "low" : level;
  if (levels.includes(want)) return want;
  const order: string[] = [...AGY_LEVELS];
  const target = order.indexOf(want);
  return [...levels].sort((a, b) => Math.abs(order.indexOf(a) - target) - Math.abs(order.indexOf(b) - target))[0]!;
}

let catalogCache: { fetchedAt: number; catalog: AgyCatalog } | null = null;

export function noteCatalog(r: NewSessionResult): void {
  const catalog = catalogFromSession(r);
  if (catalog.families.length > 0) catalogCache = { fetchedAt: Date.now(), catalog };
}

export async function loadCatalog(force: boolean): Promise<AgyCatalog> {
  if (!force && catalogCache) return catalogCache.catalog;
  const s = await getServer();
  const r = await s.request<NewSessionResult>("session/new", { cwd: paths().workspace, mcpServers: [] });
  void s.request("session/close", { sessionId: r.sessionId }).catch(() => {});
  noteCatalog(r);
  if (!catalogCache) throw new Error("Antigravity didn't list any models for this account.");
  return catalogCache.catalog;
}

/** Models the user's Antigravity login can use. */
export async function antigravityCatalog(force: boolean): Promise<{ fetchedAt: number; models: CatalogModel[] }> {
  const status = await agyCli.status();
  if (status.state !== "ok") return { fetchedAt: 0, models: [] };
  try {
    const c = await loadCatalog(force);
    return {
      fetchedAt: catalogCache?.fetchedAt ?? Date.now(),
      models: c.families.map((f) => toCatalogModel(f, c.defaultLevel)),
    };
  } catch (e) {
    console.warn("[antigravity] model list failed:", e);
    return catalogCache
      ? {
          fetchedAt: catalogCache.fetchedAt,
          models: catalogCache.catalog.families.map((f) => toCatalogModel(f, catalogCache!.catalog.defaultLevel)),
        }
      : { fetchedAt: 0, models: [] };
  }
}

/** The family and level to send for a config: always explicit. */
async function resolveConfig(config: SessionConfig): Promise<{ model: string; level: string | null }> {
  const c = await loadCatalog(false);
  const model = config.model === AGY_DEFAULT_MODEL_ID ? c.defaultFamily : config.model;
  if (!model) throw new Error("Antigravity didn't list any models for this account.");
  const family = c.families.find((f) => f.id === model);
  if (!family) throw new Error(`Antigravity doesn't offer the model "${model}" to this account.`);
  return { model, level: levelFor(config.thinkingLevel, family.levels) };
}

export async function applyConfig(s: AcpServer, sessionId: string, config: SessionConfig): Promise<void> {
  const { model, level } = await resolveConfig(config);
  await s.request("session/set_config_option", { sessionId, configId: "model", value: model });
  if (level) await s.request("session/set_config_option", { sessionId, configId: "thought_level", value: level });
}

/** Forget the listed models (a different executable was picked). */
export function clearCatalogCache(): void {
  catalogCache = null;
}
