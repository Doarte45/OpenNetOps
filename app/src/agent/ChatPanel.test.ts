import { describe, expect, it } from "vitest";
import { statusLabel } from "./ChatPanel";

const tools = [
  { name: "run_commands", label: "Run commands on devices" },
  { name: "list_devices", label: "List devices in the topology" },
] as any;

describe("statusLabel", () => {
  it("labels the non-tool phases", () => {
    expect(statusLabel({ phase: "thinking" }, tools)).toBe("Thinking…");
    expect(statusLabel({ phase: "writing" }, tools)).toBe("Writing response…");
  });

  it("uses the tool's own label for tool phases", () => {
    expect(statusLabel({ phase: "tool", toolName: "run_commands" }, tools)).toBe(
      "Run commands on devices…",
    );
  });

  it("falls back to the raw tool name when the tool is unknown", () => {
    expect(statusLabel({ phase: "tool", toolName: "mystery" }, tools)).toBe(
      "mystery…",
    );
  });
});
