import type { ModelSettings } from "../src/types/api";
import {
  DEFAULT_MODEL,
  THINKING_LEVELS,
  type ModelOptionRecord,
  type ThinkingLevel,
} from "../src/lib/modelRecord";

export { DEFAULT_MODEL, THINKING_LEVELS };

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

/** Turn whatever is in settings.json into a valid ModelSettings, migrating the
 *  pre-favorites shape ({ selectedModelId, customModels }) on the way: legacy
 *  custom models are appended to the default favorites, and a legacy selected
 *  id is resolved against them. A legacy id that isn't a custom was one of the
 *  old premade models, all of which supported reasoning and most of which
 *  accepted images; the renderer swaps in the catalog's display name (and
 *  real capabilities) once it loads. Retired aliases (RETIRED_ALIASES) are
 *  replaced in the selected model and the favorites. */
export function normalizeSettings(raw: unknown): ModelSettings {
  const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const legacyCustoms = parseModelOptions(s.customModels);

  const favoriteModels = Array.isArray(s.favoriteModels)
    ? parseModelOptions(s.favoriteModels)
    : parseModelOptions([...DEFAULT_FAVORITES, ...legacyCustoms]);

  let selectedModel = parseModelOption(s.selectedModel);
  if (!selectedModel && typeof s.selectedModelId === "string" && s.selectedModelId.trim()) {
    const id = s.selectedModelId;
    selectedModel =
      legacyCustoms.find((m) => m.id === id) ?? { id, name: id, reasoning: true, vision: true };
  }

  return {
    selectedModel: selectedModel ? replaceRetired(selectedModel) : DEFAULT_MODEL,
    // Replaced in place, keeping the list's order; a replacement that's
    // already a favorite isn't added twice.
    favoriteModels: parseModelOptions(favoriteModels.map(replaceRetired)),
    thinkingLevel: isThinkingLevel(s.thinkingLevel) ? s.thinkingLevel : "off",
  };
}
