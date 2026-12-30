// Renderer half of the Antigravity harness (main half:
// electron/antigravityHarness.ts).
//
// AntigravityAgent stands in for pi's Agent the same way ClaudeAgent and
// CodexAgent do: it exposes the slice of pi's API that ChatPanel and App use
// and turns ACP session/update notifications into pi-shaped events and
// messages, so the chat UI, persistence and quick actions work unchanged.
//
// An ACP turn streams as updates, ending when session/prompt returns (main
// forwards that as an `end` event). They map onto pi's transcript like this:
//   - agent_thought_chunk  → a thinking block of the streaming assistant message
//   - agent_message_chunk  → a text block of it
//   - tool_call (ours)     → a toolCall block; the message is committed there,
//                            and the tool's result follows it as a toolResult
// Built-in tool calls agy attempts are denied by main's gate and not shown.
//
// As with the other CLI harnesses, agy keeps its own transcript (its session,
// resumed by main), so display messages it never saw (quick actions, or a
// resume that failed) are replayed into the next user message, and the
// topology is sent whenever it changed.

import { objAt, strAt, type Params } from "../lib/wire";
import type {
  AssistantMessage,
  ImageContent,
  TextContent,
  ThinkingContent,
  ToolCall,
  JsonObject,
} from "@earendil-works/pi-ai";
import type { AntigravityToolCall, AntigravityUserContent } from "../types/api";
import { emptyUsage } from "./cliAgentShared";
import { CliAgentBase, type CliAgentOptions } from "./cliAgentBase";

/** agy names OpenNetOps' MCP tools mcp_<server>_<tool>. Keep in sync with
 *  TOOL_PREFIX in antigravityHarness.ts. */
export const TOOL_PREFIX = "mcp_opennetops_";

/** ACP's per-turn usage → pi usage. agy counts cached tokens apart from
 *  inputTokens already (input + cached read + output = total), as pi does.
 *  Thinking tokens are billed as output. */
export function usageFrom(u: Params | null | undefined, target: AssistantMessage["usage"]): void {
  if (!u) return;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  target.input = n(u.inputTokens);
  target.cacheRead = n(u.cachedReadTokens);
  target.cacheWrite = n(u.cachedWriteTokens);
  target.output = n(u.outputTokens) + n(u.thoughtTokens);
  target.totalTokens = target.input + target.cacheRead + target.cacheWrite + target.output;
}

/** Tool arguments as agy sent them (parsed JSON), minus its toolSummary. */
function cleanArgs(args: unknown): JsonObject {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const { toolSummary: _summary, ...rest } = args as JsonObject;
  return rest;
}

export class AntigravityAgent extends CliAgentBase<AntigravityUserContent, AntigravityToolCall, "antigravity"> {
  /** ACP toolCallIds already shown (agy repeats tool_call updates). */
  private seenCalls = new Set<string>();
  /** The turn's last assistant message, which gets the turn's usage. */
  private usageTarget: AssistantMessage | null = null;
  /** The run is a compaction: whatever agy says about it is dropped. */
  private compacting = false;

  constructor(opts: CliAgentOptions) {
    super(opts, { harness: "antigravity", name: "Antigravity", contextWindow: 1_048_576 });
    const api = window.api.antigravity;
    this.offIpc.push(
      api.onEvent((key, kind, payload) => key === opts.key && this.onEvent(kind, (payload ?? {}) as Params)),
      // agy lost the session and main created a new one.
      api.onReset((key) => key === opts.key && this.forgetSynced()),
    );
  }

  // ---------------- lifecycle hooks ----------------

  /** The user's own words go first, so a leading "/" is checked (and
   *  neutralized by main) on what they typed, not on our context blocks. */
  protected compose(context: string[], blocks: Array<TextContent | ImageContent>): AntigravityUserContent {
    const content: AntigravityUserContent = [];
    for (const b of blocks) {
      if (b.type === "text" && b.text) content.push({ type: "text", text: b.text });
      else if (b.type === "image") content.push({ type: "image", mimeType: b.mimeType, data: b.data });
    }
    for (const text of context) content.push({ type: "text", text });
    return content;
  }

  protected send(content: AntigravityUserContent): Promise<void> {
    return window.api.antigravity.send(this.opts.key, content);
  }

  protected sendCompact(): Promise<void> {
    this.compacting = true;
    return window.api.antigravity.compact(this.opts.key);
  }

  /** The tool_call update normally shows the call first; if it hasn't (or
   *  never will), show it now so the result has a call to follow. */
  protected toolCallIdFor({ toolCallId, name, args }: AntigravityToolCall): string {
    if (!this.seenCalls.has(toolCallId)) {
      this.onToolCallUpdate({ name: TOOL_PREFIX + name, toolCallId, rawInput: args });
    }
    return toolCallId;
  }

  protected override onSettled(): void {
    this.compacting = false;
    this.usageTarget = null;
  }

  // ---------------- agy's session updates ----------------

  private onEvent(kind: string, p: Params): void {
    if (this.draining) {
      if (kind === "end" || kind === "error") this.endDrain?.();
      return;
    }
    if (!this.run) return;
    if (kind === "end") return this.onTurnEnd(p);
    if (kind === "error") return this.failRun(new Error(`Antigravity: ${p.message ?? "the turn failed."}`));
    if (kind !== "update" || this.compacting) return;
    switch (p.sessionUpdate) {
      case "agent_message_chunk":
        if (strAt(p, "content", "type") === "text") this.appendText("text", strAt(p, "content", "text") ?? "");
        break;
      case "agent_thought_chunk":
        if (strAt(p, "content", "type") === "text") this.appendText("thinking", strAt(p, "content", "text") ?? "");
        break;
      case "tool_call":
      case "tool_call_update":
        this.onToolCallUpdate(p);
        break;
      case "usage_update":
        if (typeof p.size === "number" && p.size > 0) {
          this.state.model = { ...this.state.model, contextWindow: p.size };
        }
        break;
    }
  }

  /** The assistant message being streamed, started on first use. */
  private streaming(): AssistantMessage {
    let msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (!msg) {
      msg = {
        role: "assistant",
        content: [],
        api: "google-generative-ai",
        provider: "google-antigravity",
        model: this.state.model.id,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };
      this.state.streamingMessage = msg;
      this.usageTarget = msg;
      this.emit({ type: "turn_start" });
      this.emit({ type: "message_start", message: msg });
    }
    return msg;
  }

  private appendText(kind: "text" | "thinking", chunk: string): void {
    if (!chunk) return;
    const msg = this.streaming();
    const last = msg.content.at(-1);
    if (kind === "text" && last?.type === "text") last.text += chunk;
    else if (kind === "thinking" && last?.type === "thinking") last.thinking += chunk;
    else if (kind === "text") msg.content.push({ type: "text", text: chunk } as TextContent);
    else msg.content.push({ type: "thinking", thinking: chunk } as ThinkingContent);
    this.update(msg);
  }

  private onToolCallUpdate(p: Params): void {
    const name = String(p.name ?? "");
    const id = String(p.toolCallId ?? "");
    // Built-ins are denied by main's gate; only our tools are shown.
    if (!name.startsWith(TOOL_PREFIX) || !id || this.seenCalls.has(id)) return;
    this.seenCalls.add(id);
    // The call ends this assistant message; its result follows it.
    const msg = this.streaming();
    const call: ToolCall = {
      type: "toolCall",
      id,
      name: name.slice(TOOL_PREFIX.length),
      arguments: cleanArgs(p.rawInput ?? p.args),
    };
    msg.content.push(call);
    msg.stopReason = "toolUse";
    this.commitStreaming();
  }

  private update(msg: AssistantMessage | undefined): void {
    if (msg) this.emit({ type: "message_update", message: msg, assistantMessageEvent: undefined as never });
  }

  private onTurnEnd(p: Params): void {
    const msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (msg && msg.content.length === 0) this.state.streamingMessage = undefined;
    this.commitStreaming();
    if (this.usageTarget) usageFrom(objAt(p, "usage"), this.usageTarget.usage);
    if (p.stopReason === "refusal") {
      this.failRun(new Error("Antigravity: the model refused to continue."));
      return;
    }
    this.finishRun();
  }
}
