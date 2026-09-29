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

/** A model as persisted in settings.json. Everything else (limits, pricing)
 *  comes from the live OpenRouter catalog at runtime. */
export interface ModelOptionRecord {
  id: string;
  name: string;
  reasoning: boolean;
}

export interface SettingsFile {
  /** Stored as a full record (not just an id) so a model picked from the
   *  catalog without starring it still resolves offline. */
  selectedModel: ModelOptionRecord;
  /** Starred models, pinned to the top of the picker in this order. */
  favoriteModels: ModelOptionRecord[];
  /** The user's preferred reasoning effort. The renderer clamps it to the
   *  levels the selected model supports, so it survives model switches. */
  thinkingLevel: ThinkingLevel;
}

/** Keep in sync with DEFAULT_MODEL in src/agent/models.ts. */
export const DEFAULT_MODEL: ModelOptionRecord = {
  id: "~openai/gpt-mini-latest",
  name: "GPT Mini Latest",
  reasoning: true,
};

/** Seed favorites for new installs. OpenRouter's `~vendor/family-latest`
 *  aliases always route to the newest model in the family, so this list
 *  doesn't go stale as new versions ship. */
export const DEFAULT_FAVORITES: ModelOptionRecord[] = [
  { id: "~anthropic/claude-opus-latest", name: "Claude Opus Latest", reasoning: true },
  { id: "~anthropic/claude-sonnet-latest", name: "Claude Sonnet Latest", reasoning: true },
  { id: "~anthropic/claude-haiku-latest", name: "Claude Haiku Latest", reasoning: true },
  { id: "~openai/gpt-sol-latest", name: "GPT Sol Latest", reasoning: true },
  DEFAULT_MODEL,
  { id: "~google/gemini-pro-latest", name: "Gemini Pro Latest", reasoning: true },
  { id: "~google/gemini-flash-latest", name: "Gemini Flash Latest", reasoning: true },
  { id: "~moonshotai/kimi-latest", name: "Kimi Latest", reasoning: true },
  { id: "~z-ai/glm-latest", name: "GLM Latest", reasoning: true },
];

/** Validate a persisted model record, dropping any extra fields (legacy
 *  records carried a `builtin` flag). */
export function parseModelOption(v: unknown): ModelOptionRecord | null {
  if (!v || typeof v !== "object") return null;
  const m = v as Record<string, unknown>;
  if (typeof m.id !== "string" || !m.id.trim()) return null;
  if (typeof m.name !== "string" || typeof m.reasoning !== "boolean") return null;
  return { id: m.id, name: m.name, reasoning: m.reasoning };
}

export function parseModelOptions(v: unknown): ModelOptionRecord[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: ModelOptionRecord[] = [];
  for (const item of v) {
    const m = parseModelOption(item);
    if (m && !seen.has(m.id)) {
      seen.add(m.id);
      out.push(m);
    }
  }
  return out;
}

export function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return typeof v === "string" && (THINKING_LEVELS as string[]).includes(v);
}

/** Turn whatever is in settings.json into a valid SettingsFile, migrating the
 *  pre-favorites shape ({ selectedModelId, customModels }) on the way: legacy
 *  custom models are appended to the default favorites, and a legacy selected
 *  id is resolved against them. A legacy id that isn't a custom was one of the
 *  old premade models, all of which supported reasoning; the renderer swaps in
 *  the catalog's display name once it loads. */
export function normalizeSettings(raw: unknown): SettingsFile {
  const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const legacyCustoms = parseModelOptions(s.customModels);

  const favoriteModels = Array.isArray(s.favoriteModels)
    ? parseModelOptions(s.favoriteModels)
    : parseModelOptions([...DEFAULT_FAVORITES, ...legacyCustoms]);

  let selectedModel = parseModelOption(s.selectedModel);
  if (!selectedModel && typeof s.selectedModelId === "string" && s.selectedModelId.trim()) {
    const id = s.selectedModelId;
    selectedModel = legacyCustoms.find((m) => m.id === id) ?? { id, name: id, reasoning: true };
  }

  return {
    selectedModel: selectedModel ?? DEFAULT_MODEL,
    favoriteModels,
    thinkingLevel: isThinkingLevel(s.thinkingLevel) ? s.thinkingLevel : "off",
  };
}
