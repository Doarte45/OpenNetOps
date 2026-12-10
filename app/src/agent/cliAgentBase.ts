// The part of pi's Agent surface that the CLI harness agents (ClaudeAgent,
// CodexAgent, AntigravityAgent) implement the same way: listeners, the queue
// of messages typed mid-run, held tool results, and ending a run.

import type { TSchema } from "typebox";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { CliHarness } from "../types/harness";
import { SequentialGate } from "./cliAgentShared";
import { useHarnessErrors } from "./harnessErrorStore";
import type { ModelOption, ThinkingLevel } from "./models";
import type { TopologyView } from "./topologyView";

/** What every CLI harness agent is built from (agent.ts createAgent). */
export interface CliAgentOptions {
  /** Thread id. Claude Code uses it as its own session id; main maps it to
   *  the Codex thread or agy session. */
  key: string;
  systemPrompt: string;
  tools: AgentTool<TSchema>[];
  getTopology: () => TopologyView;
  model: ModelOption;
  thinkingLevel: ThinkingLevel;
}

export abstract class CliAgentBase {
  abstract readonly state: { messages: AgentMessage[]; streamingMessage?: AgentMessage };
  abstract readonly harness: CliHarness;
  protected abstract readonly opts: CliAgentOptions;

  protected listeners = new Set<(e: AgentEvent) => void>();
  /** Messages sent while running; delivered when the run ends (continue()). */
  protected queue: UserMessage[] = [];
  /** Tool results waiting for their assistant message to be committed. */
  protected heldResults: ToolResultMessage[] = [];
  /** Aborted on Stop, rejection and dispose; handed to tool.execute so a
   *  gated tool whose approval resolves after Stop doesn't run (as with pi). */
  protected toolAbort = new AbortController();
  /** Runs the approval-gated tools one at a time: a CLI may call several
   *  tools at once, and only one approval can be on screen at a time. */
  protected readonly sequential = new SequentialGate();

  abstract prompt(message: AgentMessage): Promise<void>;
  /** Stop the in-flight turn and ignore its remaining frames. */
  protected abstract cutTurn(): void;
  /** End the run: keep a partial reply, flush results, emit agent_end.
   *  Returns the run that was in flight, if any. */
  protected abstract settle(): { resolve(): void; reject(e: Error): void } | null;

  subscribe(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async continue(): Promise<void> {
    if (this.queue.length === 0) return;
    const [first, ...rest] = this.queue;
    this.queue = rest;
    await this.prompt(first);
  }

  /** Queue a message typed while the agent is working. It goes in as the next
   *  prompt once the run ends; ChatPanel's send() loop calls continue(). */
  steer(message: AgentMessage): void {
    this.queue.push(message as UserMessage);
  }

  hasQueuedMessages(): boolean {
    return this.queue.length > 0;
  }

  clearAllQueues(): void {
    this.queue = [];
  }

  abort(): void {
    this.cutTurn();
    this.finishRun();
  }

  protected emit(e: AgentEvent): void {
    for (const l of this.listeners) l(e);
  }

  /** Append held tool results once no assistant message is mid-stream, so
   *  they always follow the message that called them. */
  protected flushResults(): void {
    if (this.state.streamingMessage || this.heldResults.length === 0) return;
    const results = this.heldResults;
    this.heldResults = [];
    this.state.messages = [...this.state.messages, ...results];
    for (const r of results) {
      this.emit({ type: "message_start", message: r });
      this.emit({ type: "message_end", message: r });
    }
  }

  protected abortTools(): void {
    this.toolAbort.abort();
    this.toolAbort = new AbortController();
  }

  protected finishRun(): void {
    this.settle()?.resolve();
  }

  /** End the run with an error, and keep it as the harness's last error
   *  (Settings shows it on the harness's card). */
  protected failRun(e: unknown): void {
    const run = this.settle();
    if (!run) return;
    const error = e instanceof Error ? e : new Error(String(e));
    useHarnessErrors.getState().record(this.harness, this.opts.key, error.message);
    run.reject(error);
  }
}
