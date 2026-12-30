/**
 * The run lifecycle cliAgentBase.ts owns, checked against every CLI harness:
 * wait for the last turn to drain, start the CLI, go live, deliver, stop,
 * settle. How each harness decodes its CLI's events is in its own test file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import { fakeTools, flush, HARNESS_CASES, user, type HarnessDriver } from "./cliAgentFakes";
import { useHarnessErrors } from "./harnessErrorStore";
import { loose } from "./looseMessage";
import { rejectedResult } from "./tools";

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe.each(HARNESS_CASES)("$harness run lifecycle", ({ harness, synced, name, install }) => {
  let cli: HarnessDriver;
  const seen = (m: object) => ({ ...m, [synced]: true }) as unknown as AgentMessage;
  const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
  const roles = (messages: AgentMessage[]) => messages.map((m) => m.role);

  beforeEach(() => {
    cli = install();
    useHarnessErrors.setState({ last: {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { window?: unknown }).window;
  });

  /** One whole turn. */
  async function turn(agent: ReturnType<HarnessDriver["makeAgent"]>, text: string, answer: string) {
    const done = agent.prompt(user(text));
    await flush();
    cli.say(answer);
    cli.end();
    await done;
  }

  /** Hold the CLI's start until the test lets it go. */
  function holdStart() {
    const start = deferred<{ resumed: boolean }>();
    cli.api.start.mockReturnValueOnce(start.promise);
    return start;
  }

  describe("a run", () => {
    it("emits pi's events in order and starts the CLI once", async () => {
      const agent = cli.makeAgent();
      const events: string[] = [];
      agent.subscribe((e) => e.type !== "message_update" && events.push(e.type));
      await turn(agent, "hi", "Hello.");
      expect(events).toEqual([
        "agent_start",
        "message_start",
        "message_end",
        "turn_start",
        "message_start",
        "message_end",
        "agent_end",
      ]);
      expect(agent.state.isStreaming).toBe(false);
      await turn(agent, "again", "Hello again.");
      expect(cli.api.start).toHaveBeenCalledOnce();
      expect(roles(agent.state.messages)).toEqual(["user", "assistant", "user", "assistant"]);
    });

    it("refuses a second prompt while one is running or starting", async () => {
      const start = holdStart();
      const agent = cli.makeAgent();
      void agent.prompt(user("one"));
      await expect(agent.prompt(user("two"))).rejects.toThrow("already running");
      start.resolve({ resumed: false });
      await flush();
      await expect(agent.prompt(user("two"))).rejects.toThrow("already running");
      expect(cli.prompts()).toHaveLength(1);
    });

    it("delivers a message queued mid-run with continue()", async () => {
      const agent = cli.makeAgent();
      const done = agent.prompt(user("one"));
      await flush();
      agent.steer(user("two"));
      cli.say("One.");
      cli.end();
      await done;
      expect(agent.hasQueuedMessages()).toBe(true);
      void agent.continue();
      await flush();
      expect(cli.prompts()[1]).toBe("two");
      expect(agent.hasQueuedMessages()).toBe(false);
    });

    it("rejects when the CLI can't start, and tries again on the next prompt", async () => {
      const agent = cli.makeAgent();
      cli.api.start.mockRejectedValueOnce(new Error("not installed"));
      await expect(agent.prompt(user("hi"))).rejects.toThrow("not installed");
      await turn(agent, "hi", "Hello.");
      expect(cli.api.start).toHaveBeenCalledTimes(2);
    });

    it("replays a message that never reached the CLI", async () => {
      const agent = cli.makeAgent();
      cli.api.send.mockRejectedValueOnce(new Error("isn't installed"));
      await expect(agent.prompt(user("first"))).rejects.toThrow("isn't installed");
      expect(useHarnessErrors.getState().last[harness]).toMatchObject({ message: "isn't installed", seen: false });
      void agent.prompt(user("second"));
      await flush();
      expect(cli.prompts()[0]).toContain("User: first");
      expect(cli.prompts()[0]).toContain("<topology>");
    });

    it("fails when the CLI exits, and recovers on the next prompt", async () => {
      const agent = cli.makeAgent();
      const done = agent.prompt(user("hi"));
      await flush();
      cli.closed("exit 1");
      await expect(done).rejects.toThrow(`${name} exited: exit 1`);
      expect(agent.state.isStreaming).toBe(false);
      cli.api.start.mockResolvedValue({ resumed: true });
      await turn(agent, "again", "Hello.");
      expect(loose(agent.state.messages.at(-1)).content[0].text).toBe("Hello.");
    });
  });

  describe("Stop", () => {
    it("keeps the partial reply and drops the cut-off turn's events until it ends", async () => {
      const agent = cli.makeAgent();
      const done = agent.prompt(user("long task"));
      await flush();
      cli.partial("partial");
      agent.abort();
      await done;
      expect(cli.api.interrupt).toHaveBeenCalledOnce();
      expect(loose(agent.state.messages.at(-1))).toMatchObject({ role: "assistant", stopReason: "aborted" });
      const count = agent.state.messages.length;
      cli.say("late");
      expect(agent.state.messages).toHaveLength(count);
      cli.endCut();
      // Stop isn't an error: Settings doesn't show it or light the gear.
      expect(useHarnessErrors.getState().last).toEqual({});
      await turn(agent, "again", "fresh");
      expect(loose(agent.state.messages.at(-1)).content[0].text).toBe("fresh");
    });

    it("sends nothing when pressed while the CLI is starting", async () => {
      const start = holdStart();
      const agent = cli.makeAgent();
      const done = agent.prompt(user("shut everything down"));
      await flush();
      agent.abort();
      // Doesn't wait for a start that may take long or never finish.
      await done;
      start.resolve({ resumed: false });
      await flush();
      expect(cli.prompts()).toEqual([]);
      expect(agent.state.isStreaming).toBe(false);
      // What the user typed stays in the Thread, and the CLI hears of it with
      // the next prompt, as for a message that never reached it.
      expect(roles(agent.state.messages)).toEqual(["user"]);
      await turn(agent, "just list them", "r1.");
      expect(cli.prompts()).toHaveLength(1);
      expect(cli.prompts()[0]).toContain("User: shut everything down");
      expect(cli.api.start).toHaveBeenCalledOnce();
    });

    it("tells listeners about the message it kept, so the Thread saves it", async () => {
      holdStart();
      const agent = cli.makeAgent();
      const events: string[] = [];
      agent.subscribe((e) => events.push(e.type));
      const done = agent.prompt(user("hi"));
      await flush();
      agent.abort();
      await done;
      expect(events).toEqual(["message_start", "message_end"]);
    });

    it("isn't undone by a new prompt while the CLI is still starting", async () => {
      const start = holdStart();
      const agent = cli.makeAgent();
      const first = agent.prompt(user("first"));
      await flush();
      agent.abort();
      await first;
      const second = agent.prompt(user("second"));
      start.resolve({ resumed: false });
      await flush();
      expect(cli.prompts()).toHaveLength(1);
      cli.say("Second.");
      cli.end();
      await second;
      expect(roles(agent.state.messages)).toEqual(["user", "user", "assistant"]);
    });

    it("ignores a start that fails after it", async () => {
      const start = holdStart();
      const agent = cli.makeAgent();
      const done = agent.prompt(user("hi"));
      await flush();
      agent.abort();
      await expect(done).resolves.toBeUndefined();
      start.reject(new Error("not installed"));
      await flush();
      expect(useHarnessErrors.getState().last).toEqual({});
      await turn(agent, "again", "Hello.");
      expect(cli.api.start).toHaveBeenCalledTimes(2);
    });

    it("sends nothing when pressed while an earlier turn winds down", async () => {
      const agent = cli.makeAgent();
      const first = agent.prompt(user("first"));
      await flush();
      agent.abort();
      await first;
      const second = agent.prompt(user("second"));
      await flush();
      agent.abort();
      await second;
      cli.endCut();
      await flush();
      expect(cli.prompts()).toHaveLength(1);
      expect(cli.api.interrupt).toHaveBeenCalledOnce();
    });

    it("sends nothing when pressed after a rejected Approval", async () => {
      const agent = cli.makeAgent();
      const first = agent.prompt(user("remove r1"));
      await flush();
      cli.toolCall("t1", "remove_items", { ids: ["r1"] });
      await first;
      const second = agent.prompt(user("second"));
      await flush();
      agent.abort();
      await second;
      cli.endCut();
      await flush();
      expect(cli.prompts()).toHaveLength(1);
    });

    it("lets the next prompt through when the cut-off turn never ends", async () => {
      vi.useFakeTimers();
      const agent = cli.makeAgent();
      const first = agent.prompt(user("first"));
      await vi.advanceTimersByTimeAsync(0);
      agent.abort();
      await first;
      void agent.prompt(user("second"));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(cli.prompts()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(cli.prompts()).toHaveLength(2);
    });
  });

  describe("compactNative", () => {
    it("asks the CLI to compact and leaves the Thread alone", async () => {
      const agent = cli.makeAgent();
      const done = agent.compactNative();
      await flush();
      expect(cli.compactions()).toBe(1);
      cli.end();
      await expect(done).resolves.toBe(true);
      expect(agent.state.messages).toEqual([]);
    });

    it("asks nothing when stopped while the CLI is starting", async () => {
      const start = holdStart();
      const agent = cli.makeAgent();
      const done = agent.compactNative();
      await flush();
      agent.abort();
      await expect(done).resolves.toBe(false);
      start.resolve({ resumed: false });
      await flush();
      expect(cli.compactions()).toBe(0);
      expect(agent.state.messages).toEqual([]);
    });

    it("says it didn't compact when stopped midway", async () => {
      const agent = cli.makeAgent();
      const done = agent.compactNative();
      await flush();
      agent.abort();
      await expect(done).resolves.toBe(false);
      expect(cli.api.interrupt).toHaveBeenCalledOnce();
    });
  });

  describe("dispose", () => {
    it("settles a run in flight and closes the CLI's session", async () => {
      const agent = cli.makeAgent();
      const events: string[] = [];
      const done = agent.prompt(user("hi"));
      await flush();
      agent.subscribe((e) => events.push(e.type));
      agent.dispose();
      await expect(done).resolves.toBeUndefined();
      expect(events).toEqual([]);
      expect(cli.api.close).toHaveBeenCalledWith("chat-1");
    });

    it("sends nothing when the CLI finishes starting afterwards", async () => {
      const start = holdStart();
      const agent = cli.makeAgent();
      const done = agent.prompt(user("hi"));
      await flush();
      agent.dispose();
      await done;
      start.resolve({ resumed: false });
      await flush();
      expect(cli.prompts()).toEqual([]);
    });

    it.each(["prompt", "compactNative"] as const)("doesn't start the CLI again for a waiting %s", async (what) => {
      const agent = cli.makeAgent();
      const first = agent.prompt(user("first"));
      await flush();
      agent.abort();
      await first;
      // The process exits while winding down, so Claude's next run must start it.
      const waiting = what === "prompt" ? agent.prompt(user("second")) : agent.compactNative();
      cli.closed(null);
      agent.dispose();
      await waiting;
      await flush();
      expect(cli.api.start).toHaveBeenCalledOnce();
      expect(cli.prompts()).toHaveLength(1);
      expect(cli.compactions()).toBe(0);
    });

    it("doesn't start the CLI for a prompt made afterwards", async () => {
      const agent = cli.makeAgent();
      agent.dispose();
      await agent.prompt(user("hi"));
      expect(cli.api.start).not.toHaveBeenCalled();
    });
  });

  describe("what the CLI hasn't seen", () => {
    const earlier = () => [seen(user("earlier question")), seen(reply("earlier answer"))];

    it("replays the whole conversation when the CLI no longer has it", async () => {
      const agent = cli.makeAgent();
      agent.state.messages = earlier();
      await turn(agent, "follow-up", "Sure.");
      const first = cli.prompts()[0]!;
      expect(first).toContain("<earlier_conversation>");
      expect(first).toContain("User: earlier question");
      expect(first).toContain("Assistant: earlier answer");
      // Once: the new conversation has it now.
      await turn(agent, "thanks", "Any time.");
      expect(cli.prompts()[1]).toBe("thanks");
    });

    it("replays the conversation after a compaction started the CLI", async () => {
      const agent = cli.makeAgent();
      agent.state.messages = earlier();
      const done = agent.compactNative();
      await flush();
      cli.end();
      await done;
      void agent.prompt(user("follow-up"));
      await flush();
      expect(cli.prompts()[0]).toContain("User: earlier question");
    });

    it("replays only what it missed when the CLI resumed", async () => {
      cli = install(true);
      const agent = cli.makeAgent();
      agent.state.messages = [
        ...earlier(),
        user("Quick action: show version on r1"),
        { role: "assistant", content: [{ type: "toolCall", toolCallId: "q1", name: "run_commands", arguments: {} }] } as unknown as AgentMessage,
      ];
      void agent.prompt(user("what did that show?"));
      await flush();
      const text = cli.prompts()[0]!;
      expect(text).toContain("<canvas_activity>");
      expect(text).toContain("Quick action: show version on r1");
      expect(text).not.toContain("earlier");
    });
  });

  describe("tool calls", () => {
    /** An approval-gated tool whose prompts the test answers one by one. */
    function gatedTool() {
      const approvals: Array<() => void> = [];
      const signals: AbortSignal[] = [];
      const tool = {
        ...fakeTools().listDevices,
        name: "run_commands",
        executionMode: "sequential",
        execute: vi.fn(async (_id: string, _p: unknown, signal: AbortSignal) => {
          signals.push(signal);
          await new Promise<void>((r) => approvals.push(r));
          if (signal.aborted) return rejectedResult("Stopped.");
          return { content: [{ type: "text", text: "ran" }], details: null };
        }),
      } as unknown as AgentTool<TSchema>;
      return { tool, approvals, signals };
    }

    it("end the run on a rejected Approval and are refused afterwards", async () => {
      const tools = fakeTools();
      const agent = cli.makeAgent({ tools: Object.values(tools) });
      const done = agent.prompt(user("remove r1"));
      await flush();
      cli.toolCall("t1", "remove_items", { ids: ["r1"] });
      await done;
      expect(cli.api.interrupt).toHaveBeenCalledOnce();
      expect(loose(agent.state.messages.at(-1))).toMatchObject({
        role: "toolResult",
        toolName: "remove_items",
        details: { rejected: true },
      });
      // A straggler from the interrupted turn is refused, not run.
      cli.toolCall("t2", "list_devices", {});
      await flush();
      expect(tools.listDevices.execute).not.toHaveBeenCalled();
      expect(cli.api.toolResult).toHaveBeenLastCalledWith("chat-1", expect.any(String), {
        content: [{ type: "text", text: "Stopped by the user." }],
        isError: true,
      });
    });

    it("run one at a time when they need an Approval", async () => {
      const g = gatedTool();
      const agent = cli.makeAgent({ tools: [g.tool] });
      void agent.prompt(user("configure both"));
      await flush();
      cli.toolCall("t1", "run_commands", { n: 1 });
      cli.toolCall("t2", "run_commands", { n: 2 });
      await flush();
      expect(g.tool.execute).toHaveBeenCalledTimes(1);
      g.approvals[0]!();
      await flush();
      expect(g.tool.execute).toHaveBeenCalledTimes(2);
      g.approvals[1]!();
      await flush();
      expect(cli.toolResults).toHaveLength(2);
    });

    it("see Stop while waiting for an Approval, and queued ones never run", async () => {
      const g = gatedTool();
      const agent = cli.makeAgent({ tools: [g.tool] });
      const done = agent.prompt(user("configure both"));
      await flush();
      cli.toolCall("t1", "run_commands", { n: 1 });
      cli.toolCall("t2", "run_commands", { n: 2 });
      await flush();
      agent.abort();
      await done;
      expect(g.signals[0]!.aborted).toBe(true);
      g.approvals[0]!();
      await flush();
      expect(g.tool.execute).toHaveBeenCalledTimes(1);
      expect(cli.toolResults).toHaveLength(2);
    });
  });
});
