import { describe, expect, it } from "vitest";
import { findQuickAction, repairQuickActionCalls, runQuickAction } from "./quickActions";

describe("quick actions", () => {
  it("keys the synthetic call by id so its result pairs with it", async () => {
    const agent = { state: { messages: [] as any[] } };
    const sidecar = {
      execute: async () => ({
        batches: [{ device: "R1", mode: "show", ok: true, results: [{ command: "show version", output: "x", duration_ms: 1 }] }],
      }),
    };
    await runQuickAction(agent as any, sidecar as any, findQuickAction("vyos", "show_version")!, "R1");
    const [, call, result] = agent.state.messages;
    const block = call.content[0];
    expect(block.type).toBe("toolCall");
    expect(block.id).toBeTruthy();
    expect(block.toolCallId).toBeUndefined();
    expect(result.toolCallId).toBe(block.id);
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
