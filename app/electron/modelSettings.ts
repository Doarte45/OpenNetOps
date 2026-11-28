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
  /** Accepts image input. */
  vision: boolean;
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
  id: "~openai/gpt-luna-latest",
  name: "GPT Luna Latest",
  reasoning: true,
  vision: true,
};

/** Aliases that stopped tracking their family, mapped to what replaced
 *  them. OpenAI's small models continued as the Luna line, so
 *  `~openai/gpt-mini-latest` stayed on gpt-5.4-mini (which also silently
 *  ignores long prompts). It was the default model and a default favorite,
 *  so saved settings are moved over. */
const RETIRED_ALIASES: Record<string, ModelOptionRecord> = {
  "~openai/gpt-mini-latest": DEFAULT_MODEL,
};

function replaceRetired(m: ModelOptionRecord): ModelOptionRecord {
  return RETIRED_ALIASES[m.id] ?? m;
}

/** Seed favorites for new installs. OpenRouter's `~vendor/family-latest`
 *  aliases always route to the newest model in the family, so this list
 *  doesn't go stale as new versions ship. */
export const DEFAULT_FAVORITES: ModelOptionRecord[] = [
  { id: "~anthropic/claude-opus-latest", name: "Claude Opus Latest", reasoning: true, vision: true },
  { id: "~anthropic/claude-sonnet-latest", name: "Claude Sonnet Latest", reasoning: true, vision: true },
  { id: "~anthropic/claude-haiku-latest", name: "Claude Haiku Latest", reasoning: true, vision: true },
  { id: "~openai/gpt-sol-latest", name: "GPT Sol Latest", reasoning: true, vision: true },
  DEFAULT_MODEL,
  { id: "~google/gemini-pro-latest", name: "Gemini Pro Latest", reasoning: true, vision: true },
  { id: "~google/gemini-flash-latest", name: "Gemini Flash Latest", reasoning: true, vision: true },
  { id: "~moonshotai/kimi-latest", name: "Kimi Latest", reasoning: true, vision: true },
  { id: "~z-ai/glm-latest", name: "GLM Latest", reasoning: true, vision: false },
];

/** Defaults under the Claude Code harness. These are Claude Code's model
 *  aliases, which always resolve to the newest model in each family. */
export const CLAUDE_DEFAULT_MODEL: ModelOptionRecord = {
  id: "sonnet",
  name: "Sonnet",
  reasoning: true,
  vision: true,
};

export const CLAUDE_DEFAULT_FAVORITES: ModelOptionRecord[] = [
  { id: "opus", name: "Opus", reasoning: true, vision: true },
  CLAUDE_DEFAULT_MODEL,
  { id: "haiku", name: "Haiku", reasoning: true, vision: true },
];

/** Defaults under the Codex harness. Which models a Codex login can use
 *  depends on the account, so the default is a placeholder that codexHarness
 *  resolves to the account's own default model on each turn. Keep the id in
 *  sync with CODEX_DEFAULT_MODEL_ID in codexHarness.ts. */
export const CODEX_DEFAULT_MODEL: ModelOptionRecord = {
  id: "codex-default",
  name: "Codex default",
  reasoning: true,
  vision: true,
};

/** Defaults under the Antigravity harness. The models depend on the Google
 *  account's plan, so the default is a placeholder that antigravityHarness
 *  resolves to agy's own default model before each turn. Keep the id in sync
 *  with AGY_DEFAULT_MODEL_ID in antigravityHarness.ts. */
export const ANTIGRAVITY_DEFAULT_MODEL: ModelOptionRecord = {
  id: "antigravity-default",
  name: "Antigravity default",
  reasoning: true,
  vision: true,
};

export interface SettingsDefaults {
  model: ModelOptionRecord;
  favorites: ModelOptionRecord[];
}

const OPENROUTER_DEFAULTS: SettingsDefaults = { model: DEFAULT_MODEL, favorites: DEFAULT_FAVORITES };
export const CLAUDE_DEFAULTS: SettingsDefaults = {
  model: CLAUDE_DEFAULT_MODEL,
  favorites: CLAUDE_DEFAULT_FAVORITES,
};
export const CODEX_DEFAULTS: SettingsDefaults = {
  model: CODEX_DEFAULT_MODEL,
  favorites: [],
};
export const ANTIGRAVITY_DEFAULTS: SettingsDefaults = {
  model: ANTIGRAVITY_DEFAULT_MODEL,
  favorites: [],
};

/** Validate a persisted model record, dropping any extra fields (legacy
 *  records carried a `builtin` flag). Records saved before `vision` existed
 *  default to false; the catalog overrides it once loaded. */
export function parseModelOption(v: unknown): ModelOptionRecord | null {
  if (!v || typeof v !== "object") return null;
  const m = v as Record<string, unknown>;
  if (typeof m.id !== "string" || !m.id.trim()) return null;
  if (typeof m.name !== "string" || typeof m.reasoning !== "boolean") return null;
  return { id: m.id, name: m.name, reasoning: m.reasoning, vision: m.vision === true };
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
 *  old premade models, all of which supported reasoning and most of which
 *  accepted images; the renderer swaps in the catalog's display name (and
 *  real capabilities) once it loads. Retired aliases (RETIRED_ALIASES) are
 *  replaced in the selected model and the favorites. `defaults` picks the
 *  harness's seed model and favorites (OpenRouter's when left out). */
export function normalizeSettings(
  raw: unknown,
  defaults: SettingsDefaults = OPENROUTER_DEFAULTS,
): SettingsFile {
  const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const legacyCustoms = parseModelOptions(s.customModels);

  const favoriteModels = Array.isArray(s.favoriteModels)
    ? parseModelOptions(s.favoriteModels)
    : parseModelOptions([...defaults.favorites, ...legacyCustoms]);

  let selectedModel = parseModelOption(s.selectedModel);
  if (!selectedModel && typeof s.selectedModelId === "string" && s.selectedModelId.trim()) {
    const id = s.selectedModelId;
    selectedModel =
      legacyCustoms.find((m) => m.id === id) ?? { id, name: id, reasoning: true, vision: true };
  }

  return {
    selectedModel: selectedModel ? replaceRetired(selectedModel) : defaults.model,
    // Replaced in place, keeping the list's order; a replacement that's
    // already a favorite isn't added twice.
    favoriteModels: parseModelOptions(favoriteModels.map(replaceRetired)),
    thinkingLevel: isThinkingLevel(s.thinkingLevel) ? s.thinkingLevel : "off",
  };
}
