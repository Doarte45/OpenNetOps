// Renderer half of the Codex harness (main half: electron/codexHarness.ts).
//
// CodexAgent stands in for pi's Agent the same way ClaudeAgent does: it
// exposes the slice of pi's API that ChatPanel and App use and turns
// app-server notifications into pi-shaped events and messages, so the chat
// UI, persistence and quick actions work unchanged.
//
// Codex reports a turn as a series of items (reasoning, agent messages,
// dynamic tool calls). They map onto pi's transcript like this:
//   - reasoning summary   → a thinking block of the streaming assistant message
//   - agentMessage        → a text block of it, streamed by delta
//   - dynamicToolCall     → a toolCall block; the message is committed there,
//                           and the tool's result follows it as a toolResult
//
// As with Claude, Codex keeps its own transcript (its thread, resumed by
// main), so display messages it never saw (quick actions, or a resume that
// failed) are replayed into the next user message, and the topology is sent
// whenever it changed.

import { numAt, objAt, strAt, type Params } from "../lib/wire";
import type {
  AssistantMessage,
  ImageContent,
  TextContent,
  ThinkingContent,
  ToolCall,
  JsonObject,
} from "@earendil-works/pi-ai";
import type { CodexToolCall, CodexUserInput } from "../types/api";
import { emptyUsage, strings, uuid } from "./cliAgentShared";
import { CliAgentBase, type CliAgentOptions } from "./cliAgentBase";

/** Codex's token counts → pi usage. Codex counts cached input inside
 *  inputTokens; pi keeps it apart. */
export function usageFrom(u: Params | undefined, target: AssistantMessage["usage"]): void {
  if (!u) return;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  const cached = n(u.cachedInputTokens);
  target.input = Math.max(0, n(u.inputTokens) - cached);
  target.cacheRead = cached;
  target.cacheWrite = n(u.cacheWriteInputTokens);
  target.output = n(u.outputTokens);
  target.totalTokens = target.input + target.cacheRead + target.cacheWrite + target.output;
}

export class CodexAgent extends CliAgentBase<CodexUserInput, CodexToolCall, "codex"> {
  /** Blocks of the streaming message, by Codex item id. */
  private blocks = new Map<string, TextContent | ThinkingContent>();
  /** The assistant message that turn's next token-usage report belongs to. */
  private usageTarget: AssistantMessage | null = null;
  /** Error reported by an `error` notification, for the failed turn. */
  private turnError: string | null = null;

  constructor(opts: CliAgentOptions) {
    super(opts, { harness: "codex", name: "Codex", contextWindow: 256_000 });
    const api = window.api.codex;
    this.offIpc.push(
      api.onEvent((key, method, params) => key === opts.key && this.onEvent(method, (params ?? {}) as Params)),
      // Codex lost the thread and main started a new one.
      api.onReset((key) => key === opts.key && this.forgetSynced()),
    );
  }

  // ---------------- lifecycle hooks ----------------

  protected compose(context: string[], blocks: Array<TextContent | ImageContent>): CodexUserInput {
    const input: CodexUserInput = context.map((text) => ({ type: "text", text, text_elements: [] }));
    for (const b of blocks) {
      if (b.type === "text" && b.text) input.push({ type: "text", text: b.text, text_elements: [] });
      else if (b.type === "image") input.push({ type: "image", url: `data:${b.mimeType};base64,${b.data}` });
    }
    return input;
  }

  protected send(input: CodexUserInput): Promise<void> {
    this.turnError = null;
    return window.api.codex.send(this.opts.key, uuid(), input);
  }

  protected sendCompact(): Promise<void> {
    return window.api.codex.compact(this.opts.key);
  }

  protected toolCallIdFor(call: CodexToolCall): string {
    return call.toolCallId;
  }

  protected override onSettled(): void {
    this.usageTarget = null;
  }

  // ---------------- Codex's notifications ----------------

  private onEvent(method: string, p: Params): void {
    if (this.draining) {
      if (method === "turn/completed") this.endDrain?.();
      return;
    }
    if (!this.run) return;
    switch (method) {
      case "item/started":
        this.onItemStarted(objAt(p, "item") ?? {});
        break;
      case "item/agentMessage/delta":
        this.appendDelta(p.itemId, "text", p.delta);
        break;
      case "item/reasoning/summaryTextDelta":
        this.appendDelta(p.itemId, "thinking", p.delta);
        break;
      case "item/completed":
        this.onItemCompleted(objAt(p, "item") ?? {});
        break;
      case "thread/tokenUsage/updated": {
        if (this.usageTarget) usageFrom(objAt(p, "tokenUsage", "last"), this.usageTarget.usage);
        const window = numAt(p, "tokenUsage", "modelContextWindow");
        if (window !== undefined) this.state.model = { ...this.state.model, contextWindow: window };
        break;
      }
      case "error":
        if (!p.willRetry) this.turnError = strAt(p, "error", "message") ?? "Codex reported an error.";
        break;
      case "turn/completed":
        this.onTurnCompleted(objAt(p, "turn") ?? {});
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
        api: "openai-responses",
        provider: "openai-codex",
        model: this.state.model.id,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };
      this.blocks.clear();
      this.state.streamingMessage = msg;
      this.usageTarget = msg;
      this.emit({ type: "turn_start" });
      this.emit({ type: "message_start", message: msg });
    }
    return msg;
  }

  private onItemStarted(item: Params): void {
    const id = String(item.id ?? "");
    if (item.type === "agentMessage") {
      const msg = this.streaming();
      const block: TextContent = { type: "text", text: strAt(item, "text") ?? "" };
      this.blocks.set(id, block);
      msg.content.push(block);
      this.update(msg);
    } else if (item.type === "reasoning") {
      const msg = this.streaming();
      const block: ThinkingContent = { type: "thinking", thinking: strings(item.summary).join("\n") };
      this.blocks.set(id, block);
      msg.content.push(block);
      this.update(msg);
    } else if (item.type === "dynamicToolCall") {
      // The call ends this assistant message; its result follows it.
      const msg = this.streaming();
      const call: ToolCall = { type: "toolCall", id, name: String(item.tool ?? ""), arguments: (objAt(item, "arguments") ?? {}) as JsonObject };
      msg.content.push(call);
      msg.stopReason = "toolUse";
      this.commitStreaming();
    }
  }

  private appendDelta(itemId: unknown, kind: "text" | "thinking", delta: unknown): void {
    const block = this.blocks.get(String(itemId));
    if (!block || typeof delta !== "string") return;
    if (kind === "text" && block.type === "text") block.text += delta;
    else if (kind === "thinking" && block.type === "thinking") block.thinking += delta;
    else return;
    this.update(this.state.streamingMessage as AssistantMessage);
  }

  private onItemCompleted(item: Params): void {
    const block = this.blocks.get(String(item.id ?? ""));
    // The completed item is authoritative; deltas can be dropped or partial.
    if (item.type === "agentMessage" && block?.type === "text" && typeof item.text === "string") {
      block.text = item.text;
      this.update(this.state.streamingMessage as AssistantMessage);
    }
  }

  private update(msg: AssistantMessage | undefined): void {
    if (msg) this.emit({ type: "message_update", message: msg, assistantMessageEvent: undefined as never });
  }

  protected override commitStreaming(): void {
    this.blocks.clear();
    super.commitStreaming();
  }

  private onTurnCompleted(turn: Params): void {
    // Drop an empty message (e.g. reasoning never surfaced as text).
    const msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (msg && msg.content.length === 0) this.state.streamingMessage = undefined;
    this.commitStreaming();
    if (turn.status === "failed") {
      this.failRun(new Error(`Codex: ${strAt(turn, "error", "message") ?? this.turnError ?? "the turn failed."}`));
      return;
    }
    this.finishRun();
  }
}
