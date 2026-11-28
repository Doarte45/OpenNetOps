import type { Model } from "@earendil-works/pi-ai";
import type { CatalogModel } from "../types/api";

/** A selectable LLM as persisted in settings.json (the selected model and the
 *  starred favorites). Limits and pricing aren't persisted — they come from
 *  the live OpenRouter catalog when it's loaded (see buildModel).
 *  `reasoning` mirrors whether OpenRouter lists "reasoning" in the model's
 *  supported_parameters; it gates the thinking-level control. */
export interface ModelOption {
  id: string;
  name: string;
  /** True if the model accepts a reasoning/thinking effort parameter. */
  reasoning: boolean;
  /** True if the model accepts image input. */
  vision: boolean;
}

/** Reasoning effort levels, weakest first. Apart from "off" these match
 *  OpenRouter's `reasoning.effort` values one-to-one (and pi's levels). Which
 *  ones a given model accepts comes from reasoningSupport(). */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export const THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** Offered for reasoning models whose efforts OpenRouter doesn't list. */
const GENERIC_EFFORTS: ThinkingLevel[] = ["low", "medium", "high"];

/** Default model for new installs and for internal calls (e.g. chat
 *  auto-titling) so picking an expensive model doesn't inflate those. It's an
 *  OpenRouter `-latest` alias, so it tracks the newest GPT Luna on its own.
 *  (It used to be `~openai/gpt-mini-latest`; OpenAI's small models continued
 *  as the Luna line, so that alias stopped moving and stayed on gpt-5.4-mini.
 *  Saved settings are migrated in electron/modelSettings.ts.)
 *  Keep in sync with DEFAULT_MODEL in electron/modelSettings.ts. */
export const DEFAULT_MODEL: ModelOption = {
  id: "~openai/gpt-luna-latest",
  name: "GPT Luna Latest",
  reasoning: true,
  vision: true,
};
export const DEFAULT_MODEL_ID = DEFAULT_MODEL.id;

/** Upper bound on the output tokens we request, even when a model allows more.
 *  OpenRouter checks the account balance against max_tokens up front and
 *  rejects requests it couldn't cover, so asking for a model's full 128k+
 *  would fail on low-credit accounts. 32k leaves room for reasoning plus a
 *  long answer. */
export const MAX_OUTPUT_TOKENS = 32_000;

/** Shared model defaults. `baseUrl` is filled in per-agent in createAgent so LLM
 *  traffic is routed through the sidecar proxy (whose port is dynamic) — the
 *  renderer never holds the real provider key. The cost/contextWindow/maxTokens
 *  values here are only fallbacks for when the catalog hasn't loaded. pi
 *  computes each reply's `usage.cost` from `cost`, so those turns show as free. */
const MODEL_TEMPLATE: Omit<Model<any>, "baseUrl" | "id" | "name" | "reasoning" | "input"> = {
  api: "openai-completions",
  provider: "openrouter",
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
  headers: {
    "HTTP-Referer": "https://opennetops.local",
    "X-Title": "OpenNetOps",
  },
  // Our baseUrl points at the local sidecar proxy, not openrouter.ai, so pi
  // can't auto-detect the reasoning wire format. Force OpenRouter's nested
  // `reasoning: { effort }` shape, which the sidecar forwards untouched.
  // The per-model `thinkingLevelMap` is filled in by buildModel.
  compat: { thinkingFormat: "openrouter" },
};

export interface ReasoningSupport {
  /** Levels the model accepts, weakest first; "off" only when we know how to
   *  turn its reasoning off. Empty for models without reasoning. */
  levels: ThinkingLevel[];
  /** True when `levels` comes from OpenRouter's catalog rather than the
   *  generic low/medium/high fallback. */
  listed: boolean;
  /** The model's own default level, when OpenRouter lists one. */
  defaultLevel: ThinkingLevel | null;
  /** Whether "off" is sent as `{ effort: "none" }` (models that list "none")
   *  or by omitting the reasoning field (models that don't reason unless
   *  asked). */
  offByNone: boolean;
}

function asLevel(effort: string | null): ThinkingLevel | null {
  if (effort === "none") return "off";
  return (THINKING_LEVELS as string[]).includes(effort ?? "") ? (effort as ThinkingLevel) : null;
}

/** What reasoning control the model offers, from its catalog entry. Without
 *  a catalog entry, reasoning models get the generic levels plus "off". */
export function reasoningSupport(option: ModelOption, info: CatalogModel | null): ReasoningSupport {
  if (!(info?.reasoning ?? option.reasoning)) {
    return { levels: [], listed: false, defaultLevel: null, offByNone: false };
  }
  const listedEfforts = info?.reasoningEfforts ?? [];
  const known = THINKING_LEVELS.filter((l) => l !== "off" && listedEfforts.includes(l));
  const efforts = known.length > 0 ? known : GENERIC_EFFORTS;
  const offByNone = listedEfforts.includes("none");
  // Only offer "off" when we know how to turn reasoning off: an explicit
  // "none" effort, or a model that doesn't reason unless asked. Mandatory
  // models, and models that reason by default with no "none" effort, would
  // keep reasoning while the UI claimed it was off.
  const canTurnOff =
    offByNone || (!info?.reasoningMandatory && info?.reasoningDefaultEnabled !== true);
  const levels: ThinkingLevel[] = canTurnOff ? ["off", ...efforts] : efforts;
  const defaultLevel = asLevel(info?.reasoningDefault ?? null);
  return {
    levels,
    listed: known.length > 0,
    defaultLevel: defaultLevel && levels.includes(defaultLevel) ? defaultLevel : null,
    offByNone,
  };
}

/** Whether the model accepts images. The catalog wins when loaded; otherwise
 *  the flag persisted with the option. */
export function supportsImages(option: ModelOption, info: CatalogModel | null): boolean {
  return info?.vision ?? option.vision;
}

/** The level actually used for a model: the user's preference when the model
 *  supports it, otherwise the nearest supported level, trying stronger levels
 *  first (the same order pi's clampThinkingLevel uses). A preference of "off"
 *  on a model that always reasons therefore becomes its lightest level. */
export function effectiveThinkingLevel(
  preferred: ThinkingLevel,
  support: ReasoningSupport,
): ThinkingLevel {
  const { levels } = support;
  if (levels.length === 0) return "off";
  if (levels.includes(preferred)) return preferred;
  const i = THINKING_LEVELS.indexOf(preferred);
  return (
    THINKING_LEVELS.slice(i + 1).find((l) => levels.includes(l)) ??
    THINKING_LEVELS.slice(0, i).reverse().find((l) => levels.includes(l)) ??
    levels[0]
  );
}

type LevelMap = NonNullable<Model<any>["thinkingLevelMap"]>;

/** pi's per-model level map: supported efforts pass through, unsupported ones
 *  map to null (pi treats those as unavailable), and "off" becomes either an
 *  explicit `effort: "none"` or null, which makes pi omit the reasoning field. */
function thinkingLevelMap(support: ReasoningSupport): LevelMap {
  const map: LevelMap = { off: support.offByNone ? "none" : null };
  for (const level of THINKING_LEVELS) {
    if (level !== "off") map[level] = support.levels.includes(level) ? level : null;
  }
  return map;
}

/** Build a full pi-ai Model pointed at the sidecar proxy. When the model's
 *  catalog entry is available its real context window, output limit, pricing,
 *  reasoning levels and image support replace MODEL_TEMPLATE's fallbacks.
 *  Without "image" in `input`, pi replaces image blocks with a placeholder. */
export function buildModel(
  option: ModelOption,
  info: CatalogModel | null,
  baseUrl: string,
): Model<any> {
  const support = reasoningSupport(option, info);
  return {
    ...MODEL_TEMPLATE,
    id: option.id,
    name: labelFor(option, info),
    baseUrl,
    reasoning: support.levels.length > 0,
    thinkingLevelMap: thinkingLevelMap(support),
    input: supportsImages(option, info) ? ["text", "image"] : ["text"],
    contextWindow: info?.contextLength ?? MODEL_TEMPLATE.contextWindow,
    maxTokens: Math.min(info?.maxOutput ?? MODEL_TEMPLATE.maxTokens, MAX_OUTPUT_TOKENS),
    cost: {
      ...MODEL_TEMPLATE.cost,
      input: info?.inputPrice ?? MODEL_TEMPLATE.cost.input,
      output: info?.outputPrice ?? MODEL_TEMPLATE.cost.output,
      cacheRead: info?.cacheReadPrice ?? MODEL_TEMPLATE.cost.cacheRead,
      cacheWrite: info?.cacheWritePrice ?? MODEL_TEMPLATE.cost.cacheWrite,
    },
  };
}

/** Strip OpenRouter's "Vendor: " prefix — the vendor is shown separately. */
export function displayName(catalogName: string): string {
  return catalogName.replace(/^[^:]+:\s+/, "") || catalogName;
}

/** Compact name for tight spots like the composer chip: drops the "Claude "
 *  family prefix ("Claude Opus 5.5" → "Opus 5.5"). Other names are left as
 *  is, since their first word is usually the model itself ("GPT-5", "Gemini
 *  2.5 Pro"). */
export function shortModelName(name: string): string {
  return name.replace(/^Claude\s+(?=\S)/i, "");
}

/** Vendor slug from a model id: "~anthropic/claude-opus-latest" → "anthropic". */
export function vendorOf(id: string): string {
  return id.replace(/^~/, "").split("/")[0] ?? id;
}

/** Name to show for a model: the catalog's (always current) when loaded,
 *  otherwise the name persisted with the option. */
export function labelFor(option: ModelOption, info: CatalogModel | null): string {
  return info ? displayName(info.name) : option.name;
}

export function optionFromCatalog(m: CatalogModel): ModelOption {
  return { id: m.id, name: displayName(m.name), reasoning: m.reasoning, vision: m.vision };
}

/** Short description for the picker's meta line, e.g. "reasoning low–max"
 *  or "reasoning (always on)". */
export function reasoningSummary(support: ReasoningSupport): string | null {
  if (support.levels.length === 0) return null;
  const efforts = support.levels.filter((l) => l !== "off");
  const first = efforts[0];
  const last = efforts[efforts.length - 1];
  const range = !support.listed ? "" : first === last ? ` ${first}` : ` ${first}–${last}`;
  const alwaysOn = support.levels.includes("off") ? "" : " (always on)";
  return `reasoning${range}${alwaysOn}`;
}

/** Compact token count: 1000000 → "1M", 1310720 → "1.3M", 200000 → "200K". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  return `${Math.round(n / 1000)}K`;
}

/** Price per million tokens: 2 → "$2", 0.075 → "$0.075", 0 → "free". */
export function formatPrice(n: number): string {
  return n === 0 ? "free" : `$${Number(n.toPrecision(3))}`;
}

const NEW_MODEL_WINDOW_S = 14 * 24 * 60 * 60;

/** True for models listed on OpenRouter within the last two weeks. */
export function isNewModel(info: CatalogModel, nowMs = Date.now()): boolean {
  return info.created > 0 && nowMs / 1000 - info.created < NEW_MODEL_WINDOW_S;
}

export interface PickerRow {
  option: ModelOption;
  /** Catalog entry, or null if the catalog isn't loaded / doesn't list it. */
  info: CatalogModel | null;
}

/** Search words that filter to image-capable models instead of matching
 *  names. Whole words only, so typing "vi" is still a plain name search. */
const VISION_TERMS = new Set(["vision", "image", "images"]);

/** Rows for the model picker, filtered by `query` (every whitespace-separated
 *  term must appear in the id or display name, except VISION_TERMS, which
 *  keep only models that accept images). Favorites keep their starred order;
 *  the rest of the catalog follows, newest first, with models flagged
 *  `legacy` (only Claude Code's catalog has them) listed separately.
 *  Catalogs without listing dates keep their own order. */
export function searchModels(
  query: string,
  favorites: ModelOption[],
  catalog: CatalogModel[],
): { favorites: PickerRow[]; others: PickerRow[]; legacy: PickerRow[] } {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const nameTerms = terms.filter((t) => !VISION_TERMS.has(t));
  const visionOnly = nameTerms.length < terms.length;
  const matches = (row: PickerRow) => {
    if (visionOnly && !supportsImages(row.option, row.info)) return false;
    const haystack = `${row.option.id} ${labelFor(row.option, row.info)}`.toLowerCase();
    return nameTerms.every((t) => haystack.includes(t));
  };

  const byId = new Map(catalog.map((m) => [m.id, m]));
  const favoriteIds = new Set(favorites.map((f) => f.id));
  const favoriteRows = favorites
    .map((option) => ({ option, info: byId.get(option.id) ?? null }))
    .filter(matches);
  const rest = catalog
    .filter((m) => !favoriteIds.has(m.id))
    .sort((a, b) =>
      !a.created && !b.created ? 0 : b.created - a.created || a.name.localeCompare(b.name),
    )
    .map((m) => ({ option: optionFromCatalog(m), info: m }))
    .filter(matches);
  return {
    favorites: favoriteRows,
    others: rest.filter((r) => !r.info.legacy),
    legacy: rest.filter((r) => r.info.legacy),
  };
}
