import { describe, expect, it } from "vitest";
import { findQuickAction, repairQuickActionCalls, runQuickAction } from "./quickActions";
import { fakeRunner, ok, type FakeRunnerOptions } from "./fakeRunner";

function setup(over: FakeRunnerOptions = {}) {
  const agent = { state: { messages: [] as any[] } };
  const { runner, calls } = fakeRunner({ devices: [{ name: "R1", vendor: "vyos" }], answer: (b) => ok(b, "x"), ...over });
  return { agent, runner, records: calls.records };
}

const showVersion = () => findQuickAction("vyos", "show_version")!;

describe("quick actions", () => {
  it("keys the synthetic call by id so its result pairs with it", async () => {
    const { agent, runner, records } = setup();
    expect(await runQuickAction(agent as any, runner, showVersion(), "R1")).toBe(true);
    expect(records[0]).toMatchObject({ source: "quick_action", request: "Quick action: Show version on R1" });
    const [, call, result] = agent.state.messages;
    const block = call.content[0];
    expect(block.type).toBe("toolCall");
    expect(block.id).toBeTruthy();
    expect(block.toolCallId).toBeUndefined();
    expect(result.toolCallId).toBe(block.id);
  });

  it("writes nothing when the Vault stays locked", async () => {
    const { agent, runner, records } = setup({ requestUnlock: async () => false });
    expect(await runQuickAction(agent as any, runner, showVersion(), "R1")).toBe(false);
    expect(agent.state.messages).toEqual([]);
    expect(records).toEqual([]);
  });

  it("backs out before anything runs when canStart says no", async () => {
    let executed = 0;
    const { agent, runner } = setup({
      sidecar: {
        execute: async () => {
          executed += 1;
          return { batches: [] };
        },
      },
    });
    const wrote = await runQuickAction(agent as any, runner, showVersion(), "R1", { canStart: () => false });
    expect(wrote).toBe(false);
    expect(executed).toBe(0);
    expect(agent.state.messages).toEqual([]);
  });

  it("reports a sidecar failure as a failed tool result", async () => {
    const { agent, runner } = setup({
      sidecar: {
        execute: async () => {
          throw new Error("sidecar down");
        },
      },
    });
    await runQuickAction(agent as any, runner, showVersion(), "R1");
    const result = agent.state.messages[2];
    expect(result.isError).toBe(true);
    expect(result.details).toBeNull();
    expect(result.content[0].text).toBe("Quick action failed: sidecar down");
  });

  it("asks for Approval for a config action", async () => {
    let asked = 0;
    const { agent, runner, records } = setup({
      requestApproval: async () => {
        asked += 1;
        return "reject";
      },
    });
    const action = { id: "x", label: "Set hostname", mode: "config" as const, commands: ["set system host-name r1"] };
    await runQuickAction(agent as any, runner, action, "R1");
    expect(asked).toBe(1);
    expect(records[0].status).toBe("rejected");
    const [, call, result] = agent.state.messages;
    expect(result.toolCallId).toBe(call.content[0].id);
    expect(result.details).toEqual({ rejected: true });
  });

  it("repairs calls saved with the old toolCallId key", () => {
    const old = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "toolCall", toolCallId: "q1", name: "run_commands", arguments: {} }] },
    ];
    const fixed = repairQuickActionCalls(old) as any[];
    expect(fixed[0]).toBe(old[0]);
    expect(fixed[1].content[0]).toEqual({ type: "toolCall", id: "q1", name: "run_commands", arguments: {} });
  });
});
