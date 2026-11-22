import type { SidecarClient } from "../lib/sidecar";
import type { AgentHarness } from "../types/api";
import type { SessionUsage } from "./sessionUsage";

export interface CompletionRequest {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  temperature?: number;
  /** Harness of the thread the call is for. Defaults to "pi". */
  harness?: AgentHarness;
}

export interface CompletionResult {
  text: string;
  /** Tokens and spend as reported by OpenRouter; zeros when it reports none. */
  usage: SessionUsage;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** One-shot, non-streaming chat completion through the sidecar's LLM proxy,
 *  for internal side calls (chat titles, compaction summaries) that don't go
 *  through the Agent. Returns null on any error (network, HTTP, bad JSON,
 *  empty content); `label` prefixes the logged warning. */
export async function sidecarComplete(
  sidecar: SidecarClient,
  req: CompletionRequest,
  label: string,
  signal?: AbortSignal,
): Promise<CompletionResult | null> {
  // Claude threads don't need an OpenRouter key: main runs the call through
  // Claude Code instead (Haiku, no tools; `req.model` is ignored).
  // Codex and Antigravity threads likewise run it through the user's own
  // Codex or Antigravity login.
  if (req.harness === "claude" || req.harness === "codex" || req.harness === "antigravity") {
    try {
      const cli =
        req.harness === "claude" ? window.api.claude : req.harness === "codex" ? window.api.codex : window.api.antigravity;
      const result = await cli.complete({ system: req.system, user: req.user });
      return signal?.aborted ? null : result;
    } catch (e) {
      console.warn(`[${label}] ${req.harness} completion failed:`, e);
      return null;
    }
  }
  try {
    const res = await fetch(`${sidecar.chatBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sidecar.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: req.model,
        max_tokens: req.maxTokens,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
      }),
      signal,
    });
    if (!res.ok) {
      console.warn(`[${label}] HTTP ${res.status}: ${await res.text()}`);
      return null;
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; cost?: unknown };
    };
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) return null;
    return {
      text: text.trim(),
      usage: {
        input: num(json.usage?.prompt_tokens),
        output: num(json.usage?.completion_tokens),
        cost: num(json.usage?.cost),
      },
    };
  } catch (e) {
    if (signal?.aborted) return null;
    console.warn(`[${label}] request failed:`, e);
    return null;
  }
}
