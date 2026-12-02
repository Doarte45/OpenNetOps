/**
 * The agent's transcript vs. the chat's conversation.
 *
 * Since pi 1.x the system prompt and tool declarations travel inside
 * `agent.state.messages` as `role: "system"` messages (the Agent seeds one
 * from `initialState.systemPrompt`/`tools`). They belong to the running
 * agent, not to the chat: they're rebuilt from the app's current prompt every
 * time an agent is created, never shown, and never written to chats.json.
 *
 * - `conversationOf` gives the part of a transcript the chat owns.
 * - `withSystemOf` swaps a conversation into an agent's transcript while
 *   keeping that agent's system message(s) in front; assigning a bare
 *   conversation to `agent.state.messages` would drop the system prompt.
 */

export function isSystemMessage(m: unknown): boolean {
  return !!m && typeof m === "object" && (m as { role?: unknown }).role === "system";
}

/** The transcript without its system messages. */
export function conversationOf(messages: readonly unknown[]): unknown[] {
  return messages.some(isSystemMessage) ? messages.filter((m) => !isSystemMessage(m)) : [...messages];
}

/** `conversation` behind the leading system message(s) of `transcript`
 *  (the agent's current one). System messages in `conversation` itself are
 *  dropped, so a transcript can't end up with two prompts. */
export function withSystemOf(transcript: readonly unknown[], conversation: readonly unknown[]): unknown[] {
  let head = 0;
  while (head < transcript.length && isSystemMessage(transcript[head])) head++;
  return [...transcript.slice(0, head), ...conversationOf(conversation)];
}

/** The trimmed text of a `role` message (its text blocks joined), or "" for
 *  any other message. */
export function messageText(m: unknown, role: "user" | "assistant"): string {
  if (!m || typeof m !== "object") return "";
  const msg = m as { role?: unknown; content?: unknown };
  if (msg.role !== role || !Array.isArray(msg.content)) return "";
  return msg.content
    .flatMap((c) => (c && typeof c === "object" && c.type === "text" && typeof c.text === "string" ? [c.text] : []))
    .join("")
    .trim();
}
