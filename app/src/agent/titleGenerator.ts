import type { SidecarClient } from "../lib/sidecar";
import { DEFAULT_MODEL_ID } from "./models";

// Auto-titling is pinned to the cheap default model regardless of the user's
// selected chat model — it's a frequent one-shot call and shouldn't inflate
// cost when the user picks an expensive model.
const TITLE_MODEL = DEFAULT_MODEL_ID;
const SYSTEM_PROMPT =
  "Generate a concise 3-6 word title for this network engineering chat. " +
  "Output ONLY the title — no quotes, no punctuation, no prefix.";
const MAX_TRANSCRIPT_MESSAGES = 6;
const MAX_TITLE_LENGTH = 60;

/** Flatten an AgentMessage's content blocks into a single human-readable line.
 *  Tool calls collapse to `[ran <name>]`, tool results to `[result <name>]`
 *  and images to `[image]` so we don't blow the prompt with long device
 *  output (or send image data to the title model). */
function summarizeMessageForTitle(msg: unknown): string | null {
  if (!msg || typeof msg !== "object") return null;
  const m = msg as { role?: unknown; content?: unknown; toolName?: unknown };
  const role = typeof m.role === "string" ? m.role : null;
  if (!role) return null;

  if (role === "toolResult") {
    const name = typeof m.toolName === "string" ? m.toolName : "tool";
    return `tool[result ${name}]`;
  }

  if (!Array.isArray(m.content)) return null;
  const parts: string[] = [];
  for (const c of m.content) {
    if (!c || typeof c !== "object") continue;
    const block = c as { type?: unknown; text?: unknown; name?: unknown };
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    } else if (block.type === "toolCall") {
      const name = typeof block.name === "string" ? block.name : "tool";
      parts.push(`[ran ${name}]`);
    } else if (block.type === "image") {
      parts.push("[image]");
    }
  }
  const joined = parts.join(" ").trim();
  if (!joined) return null;
  return `${role}: ${joined}`;
}

function buildTranscript(messages: unknown[]): string {
  const lines: string[] = [];
  for (const msg of messages.slice(0, MAX_TRANSCRIPT_MESSAGES)) {
    const line = summarizeMessageForTitle(msg);
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

function stripWrappingQuotes(s: string): string {
  if (s.length < 2) return s;
  const first = s[0];
  const last = s[s.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return s.slice(1, -1).trim();
  }
  return s;
}

/** One-shot LLM call to summarize a chat into a short title. Returns null on
 *  any error (network, bad JSON, empty content) — the caller falls back to
 *  whatever title is currently set. */
export async function generateChatTitle(
  sidecar: SidecarClient,
  messages: unknown[],
): Promise<string | null> {
  const transcript = buildTranscript(messages);
  if (!transcript) return null;

  try {
    const res = await fetch(`${sidecar.chatBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sidecar.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: TITLE_MODEL,
        max_tokens: 20,
        temperature: 0.3,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: transcript },
        ],
      }),
    });
    if (!res.ok) {
      console.warn(`[titleGenerator] HTTP ${res.status}: ${await res.text()}`);
      return null;
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const raw = json?.choices?.[0]?.message?.content;
    if (typeof raw !== "string") return null;
    let title = stripWrappingQuotes(raw.trim());
    if (!title) return null;
    if (title.length > MAX_TITLE_LENGTH) title = title.slice(0, MAX_TITLE_LENGTH).trim();
    return title;
  } catch (e) {
    console.warn("[titleGenerator] request failed:", e);
    return null;
  }
}
