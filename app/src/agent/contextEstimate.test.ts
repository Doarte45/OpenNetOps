import { describe, expect, it } from "vitest";
import { estimateTokens, serializeConversation } from "./contextEstimate";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } };
const assistant = (content: unknown[]) => ({ role: "assistant", content, stopReason: "stop", usage, timestamp: 1 });

describe("serializeConversation", () => {
  it("leaves thinking out but keeps visible text, tool calls and tool results", () => {
    const text = serializeConversation([
      { role: "user", content: [{ type: "text", text: "show vlans on sw1" }], timestamp: 1 },
      assistant([
        { type: "thinking", thinking: "SECRET-REASONING about which command to run" },
        { type: "text", text: "Checking sw1." },
        { type: "toolCall", id: "t", name: "run_commands", arguments: { device: "sw1" } },
      ]),
      {
        role: "toolResult",
        toolCallId: "t",
        toolName: "run_commands",
        content: [{ type: "text", text: "VLAN 10 users" }],
      },
    ]);
    expect(text).not.toContain("SECRET-REASONING");
    expect(text).not.toContain("[Assistant thinking]");
    expect(text).toBe(
      [
        "[User]: show vlans on sw1",
        "[Assistant]: Checking sw1.",
        '[Assistant tool calls]: run_commands(device="sw1")',
        "[Tool result]: VLAN 10 users",
      ].join("\n\n"),
    );
  });

  it("adds no line for an assistant message with only thinking", () => {
    const text = serializeConversation([
      { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 },
      assistant([{ type: "thinking", thinking: "just thinking" }]),
      assistant([{ type: "text", text: "hello" }]),
    ]);
    expect(text).toBe("[User]: hi\n\n[Assistant]: hello");
  });
});

describe("estimateTokens", () => {
  it("still counts thinking, which is part of the model's context", () => {
    expect(estimateTokens(assistant([{ type: "thinking", thinking: "x".repeat(400) }]))).toBe(100);
  });
});
