import type { AssistantMessage, Message, Usage } from "@earendil-works/pi-ai";

function contentText(
  content: string | readonly { type: string; text?: string }[],
  separator = "\n",
): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === "text" && block.text !== undefined) parts.push(block.text);
  }
  return parts.join(separator);
}

/*
 * Token estimates and transcript serialization for compaction.
 *
 * pi-agent-core 0.84 shipped these with its compaction harness; 1.0 removed
 * the harness. The estimates are carried over here unchanged (4 characters
 * per token, the same usage rules) so the context meter and the
 * auto-compaction threshold behave exactly as before. pi-ai 1.x has its own
 * estimator (`@earendil-works/pi-ai/utils/estimate`, 3.5 characters per
 * token); moving to it would make compaction kick in somewhat earlier.
 *
 * `serializeConversation` deliberately differs from 0.84: it leaves the
 * model's reasoning (thinking blocks) out of the summary input, as pi's own
 * compaction does since pi-durable 1.7. Providers return summaries of the
 * real reasoning, and replayed thinking is often not part of the live
 * context (a block that doesn't match its request is dropped), so including
 * it can make the summary request larger than the context it summarizes.
 * Visible text, tool calls and tool results record what happened.
 * `estimateTokens` still counts thinking: it is part of what the model gets.
 */

export const DEFAULT_COMPACTION_SETTINGS = {
  /** Headroom kept free for the next reply. */
  reserveTokens: 16384,
  /** Recent context kept verbatim through a compaction. */
  keepRecentTokens: 20000,
};

const CHARS_PER_TOKEN = 4;
const ESTIMATED_IMAGE_CHARS = 4800;
/** Each tool result is cut to this many characters in the summary input. */
const TOOL_RESULT_MAX_CHARS = 2000;

/** Messages the model sees: user, assistant and tool results. System
 *  messages (the prompt) and anything app-specific are left out. */
export type ConversationMessage = Exclude<Message, { role: "system" }>;

export function isConversationMessage(m: unknown): m is ConversationMessage {
  const role = !!m && typeof m === "object" ? (m as { role?: unknown }).role : undefined;
  return role === "user" || role === "assistant" || role === "toolResult";
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    return "[unserializable]";
  }
}

function contentChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (block?.type === "text" && block.text) chars += block.text.length;
    else if (block?.type === "image") chars += ESTIMATED_IMAGE_CHARS;
  }
  return chars;
}

/** Rough token count of one message. System messages count as 0: the
 *  estimate has always left the system prompt out. */
export function estimateTokens(message: unknown): number {
  if (!isConversationMessage(message)) return 0;
  if (message.role !== "assistant") return Math.ceil(contentChars(message.content) / CHARS_PER_TOKEN);
  let chars = 0;
  for (const block of message.content) {
    if (block.type === "text") chars += block.text.length;
    else if (block.type === "thinking") chars += block.thinking.length;
    else if (block.type === "toolCall") chars += block.name.length + safeJsonStringify(block.arguments).length;
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

export function calculateContextTokens(usage: Usage): number {
  return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function reportedUsage(m: unknown): Usage | undefined {
  if (!isConversationMessage(m) || m.role !== "assistant") return undefined;
  const a = m as AssistantMessage;
  if (a.stopReason === "aborted" || a.stopReason === "error" || !a.usage) return undefined;
  return calculateContextTokens(a.usage) > 0 ? a.usage : undefined;
}

/** The last reply's reported usage plus an estimate of everything after it;
 *  an estimate of the whole transcript when no reply reported usage. */
export function estimateContextTokens(messages: readonly unknown[]): { tokens: number } {
  let last = -1;
  for (let i = messages.length - 1; i >= 0 && last === -1; i--) if (reportedUsage(messages[i])) last = i;
  let tokens = last === -1 ? 0 : calculateContextTokens(reportedUsage(messages[last])!);
  for (let i = last + 1; i < messages.length; i++) tokens += estimateTokens(messages[i]);
  return { tokens };
}

export function shouldCompact(
  contextTokens: number,
  contextWindow: number,
  settings: { reserveTokens: number },
): boolean {
  return contextTokens > contextWindow - settings.reserveTokens;
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n[... ${text.length - maxChars} more characters truncated]`;
}

/** Plain-text rendering of a conversation for the summary prompt. Thinking
 *  blocks are left out on purpose (see the header comment). */
export function serializeConversation(messages: readonly unknown[]): string {
  const parts: string[] = [];
  for (const msg of messages) {
    if (!isConversationMessage(msg)) continue;
    if (msg.role === "user") {
      const text = contentText(msg.content, "");
      if (text) parts.push(`[User]: ${text}`);
    } else if (msg.role === "assistant") {
      const calls: string[] = [];
      for (const block of msg.content) {
        if (block.type === "toolCall") {
          const args = Object.entries(block.arguments ?? {})
            .map(([k, v]) => `${k}=${safeJsonStringify(v)}`)
            .join(", ");
          calls.push(`${block.name}(${args})`);
        }
      }
      if (msg.content.some((b) => b.type === "text")) parts.push(`[Assistant]: ${contentText(msg.content)}`);
      if (calls.length > 0) parts.push(`[Assistant tool calls]: ${calls.join("; ")}`);
    } else {
      const text = contentText(msg.content, "");
      if (text) parts.push(`[Tool result]: ${truncate(text, TOOL_RESULT_MAX_CHARS)}`);
    }
  }
  return parts.join("\n\n");
}
