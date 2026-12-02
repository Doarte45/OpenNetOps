// Model settings shapes shared by Electron main (settings.json) and the
// renderer. Plain data only, so both builds can import it.

/** Reasoning effort levels, weakest first. Apart from "off" these match
 *  OpenRouter's `reasoning.effort` values one-to-one (and pi's levels). Which
 *  ones a given model accepts comes from reasoningSupport() in agent/models. */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** A selectable LLM as persisted in settings.json (the selected model and the
 *  starred favorites). Limits and pricing aren't persisted — they come from
 *  the live OpenRouter catalog at runtime. */
export interface ModelOptionRecord {
  id: string;
  name: string;
  /** True if the model accepts a reasoning/thinking effort parameter
   *  (OpenRouter lists "reasoning" in its supported_parameters). */
  reasoning: boolean;
  /** True if the model accepts image input. */
  vision: boolean;
}

/** Default model for new installs and for internal calls (e.g. chat
 *  auto-titling) so picking an expensive model doesn't inflate those. It's an
 *  OpenRouter `-latest` alias, so it tracks the newest GPT Luna on its own.
 *  (It used to be `~openai/gpt-mini-latest`; OpenAI's small models continued
 *  as the Luna line, so that alias stopped moving and stayed on gpt-5.4-mini.
 *  Saved settings are migrated in electron/modelSettings.ts.) */
export const DEFAULT_MODEL: ModelOptionRecord = {
  id: "~openai/gpt-luna-latest",
  name: "GPT Luna Latest",
  reasoning: true,
  vision: true,
};
