import { describe, expect, it } from "vitest";
import { formatCost, sessionUsage } from "./sessionUsage";

function reply(input: number, output: number, cost: number, cacheRead = 0) {
  return {
    role: "assistant",
    content: [],
    usage: { input, output, cacheRead, cacheWrite: 0, totalTokens: input + output, cost: { total: cost } },
  };
}

describe("sessionUsage", () => {
  it("sums assistant usage, counting cache reads as input", () => {
    const messages = [
      { role: "user", content: [] },
      reply(1000, 200, 0.01, 500),
      { role: "toolResult", content: [] },
      reply(3000, 100, 0.02),
    ];
    expect(sessionUsage(messages)).toEqual({ input: 4500, output: 300, cost: 0.03 });
  });

  it("adds carried totals and skips malformed entries", () => {
    const messages = [null, 7, { role: "assistant" }, { role: "assistant", usage: { cost: {} } }, reply(10, 5, 1)];
    expect(sessionUsage(messages, { input: 100, output: 50, cost: 2 })).toEqual({
      input: 110,
      output: 55,
      cost: 3,
    });
  });
});

describe("formatCost", () => {
  it("keeps sub-cent spend visible", () => {
    expect(formatCost(0)).toBe("$0");
    expect(formatCost(0.00001)).toBe("<$0.0001");
    expect(formatCost(0.00423)).toBe("$0.0042");
    expect(formatCost(0.187)).toBe("$0.19");
    expect(formatCost(12.5)).toBe("$12.50");
  });
});
