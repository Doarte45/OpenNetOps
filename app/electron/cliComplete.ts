// One-shot completions (Thread titles, summaries) through a CLI harness: the
// part Codex's and Antigravity's complete() share. Each runs on a throwaway
// conversation of the harness's shared CLI process.

import type { CliCompleteRequest, CliCompletion } from "../src/types/api";
import type { CliLocator } from "./cliLocator";

/** The task and its input in one message: models tend to answer the text as
 *  a chat message rather than follow system instructions alone. */
export function taskPrompt(req: CliCompleteRequest): string {
  return `${req.system}\n\n<input>\n${req.user}\n</input>`;
}

/** Run `run`, which reports the throwaway conversation it opens through
 *  `opened`. Null when the CLI isn't installed, or on any failure (logged
 *  under `tag`, after `onError`). `cleanup` runs for an opened conversation
 *  either way. */
export async function oneShot<Id>(opts: {
  tag: string;
  cli: CliLocator;
  run(opened: (id: Id) => void): Promise<CliCompletion | null>;
  onError?(id: Id): void;
  cleanup(id: Id): void;
}): Promise<CliCompletion | null> {
  const status = await opts.cli.status();
  if (status.state !== "ok") return null;
  const conversation: { id?: Id } = {};
  try {
    return await opts.run((id) => (conversation.id = id));
  } catch (e) {
    console.warn(`[${opts.tag}] complete failed:`, e);
    if (conversation.id !== undefined) opts.onError?.(conversation.id);
    return null;
  } finally {
    if (conversation.id !== undefined) opts.cleanup(conversation.id);
  }
}
