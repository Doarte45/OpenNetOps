// Renderer half of the Claude Code harness (main half: electron/claudeHarness.ts).
//
// ClaudeAgent stands in for pi's Agent: it exposes the slice of pi's API
// that ChatPanel and App use (state.messages / streamingMessage, subscribe,
// prompt, steer, continue, abort) and emits pi-shaped events and messages,
// so the chat UI, persistence, usage stats and quick actions work unchanged.
//
// Two transcripts exist side by side:
//   - the display transcript (state.messages, pi format), persisted in
//     chats.json like before;
//   - Claude Code's own transcript, persisted by the CLI under the
//     claude-workspace folder and resumed by chat id.
// Messages ClaudeAgent creates itself are stamped `claudeSynced: true`.
// Anything appended after the last stamped message (quick actions run from
// the canvas, or a whole chat started under the pi harness) hasn't been seen
// by Claude, so it's summarised into the next user message.
//
// Each user message also carries the current topology (formatTopology),
// whenever it differs from the last one sent, so the model always knows
// what's on the canvas without calling list_devices first.

import { objAt, strAt, type Params } from "../lib/wire";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { ClaudeToolCall, ClaudeUserContent } from "../types/api";
import { bookSessionCost, claimToolCallId, ClaudeStream, lastSessionCostTotal } from "./claudeStream";
import { strings, uuid } from "./cliAgentShared";
import { CliAgentBase, type CliAgentOptions } from "./cliAgentBase";

/** What an image attachment can be (imageAttachments.ts accepts no other). */
type ImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export class ClaudeAgent extends CliAgentBase<ClaudeUserContent, ClaudeToolCall, "claude"> {
  /** Builds the live assistant message from stream events. */
  private readonly stream: ClaudeStream;
  private usedToolCallIds = new Set<string>();
  /** A model/reasoning change made mid-run, applied once the run ends:
   *  main restarts the CLI to apply it, which would cut the turn short. */
  private configurePending = false;
  /** Uuids of user messages sent this run that no result has consumed yet. */
  private pending = new Set<string>();
  /** Uuids of user messages whose turn was cut off (Stop or rejection). Their
   *  late result frame, even after the drain timeout, is ignored. */
  private staleIds = new Set<string>();
  /** Where Claude Code's credential comes from, from the init frame of each
   *  turn: "none" for a claude.ai plan login, else an API key source. */
  private apiKeySource: string | null = null;
  /** Whether Claude Code still had this Thread's transcript when it started. */
  private resumed = false;
  /** Claude Code's session cost total as of the last result: each reply
   *  books only the rise over it. Undefined until the first prompt; null
   *  when unknown (see bookSessionCost). */
  private costTotal: number | null | undefined;

  constructor(opts: CliAgentOptions) {
    super(opts, { harness: "claude", name: "Claude Code", contextWindow: 200_000 });
    this.stream = new ClaudeStream({
      state: this.state,
      emit: (e) => this.emit(e),
      commit: (m) => this.commit(m),
    });
    this.offIpc.push(window.api.claude.onEvent((key, m) => key === opts.key && this.onFrame(m as Params)));
  }

  // ---------------- lifecycle hooks ----------------

  protected compose(context: string[], blocks: Array<TextContent | ImageContent>): ClaudeUserContent {
    const content: ClaudeUserContent = context.map((text) => ({ type: "text", text }));
    for (const b of blocks) {
      if (b.type === "text" && b.text) content.push({ type: "text", text: b.text });
      else if (b.type === "image") {
        const mediaType = b.mimeType as ImageMediaType;
        content.push({ type: "image", source: { type: "base64", media_type: mediaType, data: b.data } });
      }
    }
    return content;
  }

  protected send(content: ClaudeUserContent): Promise<void> {
    if (this.costTotal === undefined) this.costTotal = this.resumed ? lastSessionCostTotal(this.state.messages) : 0;
    return this.sendTracked(content);
  }

  /** Claude Code's own /compact command. */
  protected sendCompact(): Promise<void> {
    return this.sendTracked([{ type: "text", text: "/compact" }]);
  }

  private sendTracked(content: ClaudeUserContent): Promise<void> {
    const id = uuid();
    this.pending = new Set([id]);
    return window.api.claude.send(this.opts.key, id, content);
  }

  protected toolCallIdFor(call: ClaudeToolCall): string {
    const { messages, streamingMessage } = this.state;
    return claimToolCallId(messages, streamingMessage, this.usedToolCallIds, call.name, call.args);
  }

  protected override onStarted(resumed: boolean): void {
    this.resumed = resumed;
  }

  protected override onCut(): void {
    for (const id of this.pending) this.staleIds.add(id);
  }

  protected override onSettled(): void {
    if (this.configurePending) this.applyConfigure();
  }

  protected override applyConfigure(): void {
    this.configurePending = !!this.run;
    if (this.run || !this.started) return;
    super.applyConfigure();
    // The restart ends whatever the old process was still winding down.
    this.endDrain?.();
  }

  protected override onClosed(error: string | null): void {
    // The next run starts the session again; resume picks the transcript up.
    this.started = null;
    super.onClosed(error);
  }

  // ---------------- Claude Code's frames ----------------

  private onFrame(m: Params): void {
    if (m.type === "result") {
      const ids = strings(m.user_message_uuids);
      if (ids.length > 0 && ids.every((id) => this.staleIds.has(id))) {
        for (const id of ids) this.staleIds.delete(id);
        this.endDrain?.();
        return;
      }
    }
    if (this.draining) {
      if (m.type === "result") this.endDrain?.();
      return;
    }
    if (!this.run) return;
    // Subagent frames (Task tool) aren't part of the main transcript; this
    // harness doesn't enable subagents anyway.
    if (m.parent_tool_use_id) return;
    switch (m.type) {
      case "system":
        if (m.subtype === "init" && typeof m.apiKeySource === "string") this.apiKeySource = m.apiKeySource;
        break;
      case "stream_event":
        this.stream.onEvent(objAt(m, "event") ?? {});
        break;
      case "assistant":
        // Normally already built from stream events; a frame that never
        // streamed (e.g. a synthetic API-error message) is committed whole.
        if (!this.stream.streamedIds.has(strAt(m, "message", "id") ?? "")) this.stream.commitWhole(objAt(m, "message"));
        break;
      case "result":
        this.onResult(m);
        break;
    }
  }

  private onResult(m: Params): void {
    const first = this.pending.values().next().value;
    const consumed = Array.isArray(m.user_message_uuids) ? strings(m.user_message_uuids) : first ? [first] : [];
    for (const id of consumed) this.pending.delete(id);

    // Only an API key is billed per token; on a Claude plan the figure is
    // Claude Code's notional estimate, not money spent.
    const billed = !!this.apiKeySource && this.apiKeySource !== "none";
    this.costTotal = bookSessionCost(this.state.messages, m.total_cost_usd, billed, this.costTotal ?? null);
    const windows = Object.values((m.modelUsage ?? {}) as Record<string, { contextWindow?: number }>);
    const window = windows.find((u) => typeof u.contextWindow === "number")?.contextWindow;
    if (window) this.state.model = { ...this.state.model, contextWindow: window };

    if (m.is_error && m.subtype !== "success") {
      const errors = strings(m.errors);
      const detail = errors.length ? errors.join("; ") : String(m.subtype);
      this.failRun(new Error(`Claude Code: ${detail}`));
      return;
    }
    if (m.is_error) {
      this.failRun(new Error(strAt(m, "result") || "Claude Code returned an error."));
      return;
    }
    if (this.pending.size === 0) this.finishRun();
  }
}
