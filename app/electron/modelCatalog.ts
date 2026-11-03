/** Slimmed-down OpenRouter catalog entry handed to the renderer. OpenRouter
 *  reports prices as per-token decimal strings; we convert them to USD per
 *  million tokens (pi's `cost` unit). Null means the catalog had no usable
 *  value — e.g. routers like openrouter/auto report -1 for "varies". */
export interface CatalogModel {
  id: string;
  /** OpenRouter's display name, vendor-prefixed ("Anthropic: Claude …"). */
  name: string;
  /** Unix seconds when the model was listed on OpenRouter. */
  created: number;
  contextLength: number | null;
  maxOutput: number | null;
  /** True if the model accepts a reasoning/thinking effort parameter. */
  reasoning: boolean;
  /** OpenRouter's `reasoning.supported_efforts` as listed (e.g. "max",
   *  "high", "none"); null when OpenRouter doesn't list them. */
  reasoningEfforts: string[] | null;
  /** Effort the model uses when none is sent; "none" means reasoning is off
   *  by default. */
  reasoningDefault: string | null;
  /** Reasoning can't be turned off. */
  reasoningMandatory: boolean;
  /** Whether the model reasons when no reasoning parameter is sent; null
   *  when OpenRouter doesn't say. */
  reasoningDefaultEnabled: boolean | null;
  /** True if the model accepts image input (OpenRouter lists "image" in its
   *  architecture.input_modalities). */
  vision: boolean;
  inputPrice: number | null;
  outputPrice: number | null;
  /** Prices for cached prompt tokens (read from / written to the provider's
   *  prompt cache); null when the model has no prompt caching. */
  cacheReadPrice: number | null;
  cacheWritePrice: number | null;
  /** An older, pinned version kept for compatibility (Claude Code lists
   *  these alongside the aliases for the newest of each family). The picker
   *  tucks them under "Legacy models". */
  legacy?: boolean;
}

function positiveNumber(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

function perMillion(v: unknown): number | null {
  const n = positiveNumber(v);
  // toPrecision trims float noise like 0.19999999999999998 -> 0.2.
  return n === null ? null : Number((n * 1_000_000).toPrecision(6));
}

/** Parse the raw `GET /api/v1/models` response. Only models that support tool
 *  calling are kept — the agent is tool-driven and fails without it — and
 *  `:batch` variants are dropped since they aren't meant for interactive chat. */
export function parseCatalog(json: unknown): CatalogModel[] {
  const data = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: CatalogModel[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, any>;
    if (typeof m.id !== "string" || !m.id || m.id.endsWith(":batch")) continue;
    const params: unknown[] = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    if (!params.includes("tools")) continue;
    const r = m.reasoning && typeof m.reasoning === "object" ? m.reasoning : {};
    const modalities: unknown[] = Array.isArray(m.architecture?.input_modalities)
      ? m.architecture.input_modalities
      : [];
    out.push({
      id: m.id,
      name: typeof m.name === "string" && m.name ? m.name : m.id,
      created: positiveNumber(m.created) ?? 0,
      contextLength: positiveNumber(m.context_length) || null,
      maxOutput: positiveNumber(m.top_provider?.max_completion_tokens) || null,
      reasoning: params.includes("reasoning"),
      reasoningEfforts: Array.isArray(r.supported_efforts)
        ? r.supported_efforts.filter((e: unknown): e is string => typeof e === "string")
        : null,
      reasoningDefault: typeof r.default_effort === "string" ? r.default_effort : null,
      reasoningMandatory: r.mandatory === true,
      reasoningDefaultEnabled: typeof r.default_enabled === "boolean" ? r.default_enabled : null,
      vision: modalities.includes("image"),
      inputPrice: perMillion(m.pricing?.prompt),
      outputPrice: perMillion(m.pricing?.completion),
      cacheReadPrice: perMillion(m.pricing?.input_cache_read),
      cacheWritePrice: perMillion(m.pricing?.input_cache_write),
    });
  }
  return out;
}

const nullableNumber = (v: unknown) => v === null || typeof v === "number";
const nullableStrings = (v: unknown) =>
  v === null || (Array.isArray(v) && v.every((e) => typeof e === "string"));

/** Shape check for entries read back from the on-disk catalog cache. */
export function isCatalogModel(v: unknown): v is CatalogModel {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    typeof m.name === "string" &&
    typeof m.created === "number" &&
    typeof m.reasoning === "boolean" &&
    nullableStrings(m.reasoningEfforts) &&
    (m.reasoningDefault === null || typeof m.reasoningDefault === "string") &&
    typeof m.reasoningMandatory === "boolean" &&
    (m.reasoningDefaultEnabled === null || typeof m.reasoningDefaultEnabled === "boolean") &&
    typeof m.vision === "boolean" &&
    nullableNumber(m.contextLength) &&
    nullableNumber(m.maxOutput) &&
    nullableNumber(m.inputPrice) &&
    nullableNumber(m.outputPrice) &&
    nullableNumber(m.cacheReadPrice) &&
    nullableNumber(m.cacheWritePrice)
  );
}
