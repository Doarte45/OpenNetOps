import type { ThinkingLevel } from "./models";

/** A slash command typed into the composer (e.g. "/model"). The menu renders
 *  these and dispatches on `kind`; keeping it as data keeps the menu and the
 *  handlers in ChatPanel in sync. */
export interface SlashCommand {
  /** Command name without the leading slash, e.g. "model". */
  name: string;
  /** Short description shown to the right of the name in the menu. */
  hint: string;
  kind: "model" | "reasoning" | "manage" | "new" | "compact";
  /** Aliases are still matched when typed explicitly but hidden from the
   *  default (empty-query) menu so they don't clutter it. */
  alias?: boolean;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "model", hint: "Change the active model", kind: "model" },
  { name: "reasoning", hint: "Set reasoning effort", kind: "reasoning" },
  { name: "manage-models", hint: "Browse models and set the API key", kind: "manage" },
  { name: "new", hint: "Start a new chat", kind: "new" },
  { name: "compact", hint: "Summarize older messages to free up context", kind: "compact" },
  // /clear is redundant with /new (a new chat starts empty); keep it as a
  // hidden alias so the familiar command still works and redirects to /new.
  { name: "clear", hint: "Start a new chat", kind: "new", alias: true },
];

/** Prefix-match commands by name (case-insensitive). `query` is the text after
 *  the leading slash; an empty query returns the visible commands (aliases are
 *  hidden until typed). Mirrors the typeahead filtering in CommandPalette. */
export function filterCommands(query: string): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_COMMANDS.filter((c) => !c.alias);
  return SLASH_COMMANDS.filter((c) => c.name.toLowerCase().startsWith(q));
}

/** Display labels for reasoning levels (the menus and the composer chip).
 *  Kept bare ("Medium", not "Reasoning: medium") — the chip's brain icon and
 *  the menu's context already say what the value is. */
export const LEVEL_LABEL: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};
