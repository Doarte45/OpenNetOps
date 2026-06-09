import type { Model } from "@earendil-works/pi-ai";

/** A selectable LLM. `builtin` entries come from PREMADE_MODELS below; the rest
 *  are user-added customs persisted in settings.json. We only persist
 *  id + name + reasoning — every other field (cost, context window, …) uses the
 *  shared defaults in MODEL_TEMPLATE, which is fine for any OpenRouter model.
 *  `reasoning` mirrors whether OpenRouter lists "reasoning" in the model's
 *  supported_parameters; it gates the thinking-level control. */
export interface ModelOption {
  id: string;
  name: string;
  builtin: boolean;
  /** True if the model accepts a reasoning/thinking effort parameter. */
  reasoning: boolean;
}

/** Global thinking-level options exposed in the UI. pi supports "minimal" and
 *  "xhigh" too, but we keep the picker to the levels OpenRouter's `effort`
 *  field accepts cleanly. "off" disables reasoning entirely. */
export type ThinkingLevel = "off" | "low" | "medium" | "high";
export const THINKING_LEVELS: ThinkingLevel[] = ["off", "low", "medium", "high"];

/** Curated list shown first in the picker. All entries are confirmed
 *  reasoning-capable against the live OpenRouter catalog. */
export const PREMADE_MODELS: ModelOption[] = [
  { id: "moonshotai/kimi-k2.6", name: "Kimi K2.6", builtin: true, reasoning: true },
  { id: "anthropic/claude-haiku-4.5", name: "Claude Haiku 4.5", builtin: true, reasoning: true },
  { id: "anthropic/claude-sonnet-4.6", name: "Claude Sonnet 4.6", builtin: true, reasoning: true },
  { id: "anthropic/claude-opus-4.8", name: "Claude Opus 4.8", builtin: true, reasoning: true },
  { id: "openai/gpt-5.5", name: "GPT-5.5", builtin: true, reasoning: true },
  { id: "openai/gpt-5.4-mini", name: "GPT-5.4 Mini", builtin: true, reasoning: true },
  { id: "google/gemini-3.5-flash", name: "Gemini 3.5 Flash", builtin: true, reasoning: true },
  { id: "google/gemini-3.1-pro-preview", name: "Gemini 3.1 Pro (Preview)", builtin: true, reasoning: true },
  { id: "qwen/qwen3.7-max", name: "Qwen3.7 Max", builtin: true, reasoning: true },
  { id: "qwen/qwen3.7-plus", name: "Qwen3.7 Plus", builtin: true, reasoning: true },
  { id: "z-ai/glm-5.1", name: "GLM-5.1", builtin: true, reasoning: true },
];

/** Default model used for new installs and for internal calls (e.g. chat
 *  auto-titling) so picking an expensive model doesn't inflate those. */
export const DEFAULT_MODEL_ID = "openai/gpt-5.4-mini";

/** Shared model defaults. `baseUrl` is filled in per-agent in createAgent so LLM
 *  traffic is routed through the sidecar proxy (whose port is dynamic) — the
 *  renderer never holds the real provider key. */
const MODEL_TEMPLATE: Omit<Model<any>, "baseUrl" | "id" | "name" | "reasoning"> = {
  api: "openai-completions",
  provider: "openrouter",
  input: ["text"],
  cost: { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
  headers: {
    "HTTP-Referer": "https://opennetops.local",
    "X-Title": "OpenNetOps",
  },
  // Our baseUrl points at the local sidecar proxy, not openrouter.ai, so pi
  // can't auto-detect the reasoning wire format. Force OpenRouter's nested
  // `reasoning: { effort }` shape, which the sidecar forwards untouched.
  compat: { thinkingFormat: "openrouter" },
  // Map the "off" level to null so it's treated as unsupported: when reasoning
  // is off pi sends no reasoning field at all, instead of `{ effort: "none" }`
  // (which OpenRouter doesn't accept). low/medium/high pass through unmapped.
  thinkingLevelMap: { off: null },
};

/** Build a full pi-ai Model from an id + display name, pointed at the sidecar
 *  proxy. `reasoning` enables the thinking-effort parameter for models that
 *  support it. Custom and premade models share MODEL_TEMPLATE's defaults. */
export function buildModel(
  id: string,
  name: string,
  baseUrl: string,
  reasoning: boolean,
): Model<any> {
  return { ...MODEL_TEMPLATE, id, name, baseUrl, reasoning };
}

/** Resolve a model id against premade + custom lists, falling back to the
 *  default. Used to render the active model and to construct the agent's Model. */
export function resolveModel(id: string, customs: ModelOption[]): ModelOption {
  const all = [...PREMADE_MODELS, ...customs];
  return (
    all.find((m) => m.id === id) ??
    all.find((m) => m.id === DEFAULT_MODEL_ID) ??
    PREMADE_MODELS[0]
  );
}
