import { describe, expect, it } from "vitest";
import { statusLabel } from "./ChatPanel";
import { batchesFromResult, toolCardStatus } from "./toolSummary";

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


const okBatch = {
  device: "R1",
  mode: "show",
  ok: true,
  error: null,
  results: [{ command: "show ver", output: "IOS 15", duration_ms: 120 }],
};
const failedBatch = {
  device: "R2",
  mode: "show",
  ok: false,
  error: "connection refused",
  results: [],
};

describe("batchesFromResult", () => {
  it("reads structured BatchResult[] from details (tool/quick-action shape)", () => {
    const got = batchesFromResult([okBatch, failedBatch], "R1: ok\nR2: FAILED");
    expect(got?.map((b) => b.device)).toEqual(["R1", "R2"]);
    expect(got?.[1].error).toBe("connection refused");
  });

  it("falls back to JSON text when details are missing", () => {
    const got = batchesFromResult(undefined, JSON.stringify({ batches: [failedBatch] }));
    expect(got?.[0].ok).toBe(false);
  });

  it("returns null for plain text with no details", () => {
    expect(batchesFromResult(null, "Quick action failed: boom")).toBeNull();
  });

  it("falls back to JSON text when details hold no usable batches", () => {
    const got = batchesFromResult([], JSON.stringify({ batches: [failedBatch] }));
    expect(got?.[0].device).toBe("R2");
  });

  it("drops malformed batch entries", () => {
    expect(batchesFromResult([okBatch, { nope: true }, null], "")).toHaveLength(1);
  });
});

describe("toolCardStatus", () => {
  const text = (t: string) => [{ type: "text", text: t }];

  it("marks a run_commands result with a failed batch as failed", () => {
    const s = toolCardStatus("run_commands", {
      content: text("R1 ok\nR2 FAILED: connection refused"),
      details: [okBatch, failedBatch],
    });
    expect(s.state).toBe("failed");
    expect(s.failed).toBe(1);
    expect(s.batches).toHaveLength(2);
  });

  it("is ok when every batch succeeded", () => {
    const s = toolCardStatus("run_commands", { content: text("ok"), details: [okBatch] });
    expect(s.state).toBe("ok");
    expect(s.failed).toBe(0);
  });

  it("treats an errored result without batches as failed (quick action execute threw)", () => {
    const s = toolCardStatus("run_commands", {
      content: text("Quick action failed: sidecar down"),
      details: null,
      isError: true,
    });
    expect(s.state).toBe("failed");
  });

  it("reports running/skipped before a result arrives", () => {
    expect(toolCardStatus("run_commands", undefined).state).toBe("running");
    expect(toolCardStatus("run_commands", undefined, true).state).toBe("skipped");
  });

  it("recognizes rejected calls", () => {
    const s = toolCardStatus("run_commands", {
      content: text("rejected"),
      details: { rejected: true },
    });
    expect(s.state).toBe("rejected");
    expect(s.batches).toBeNull();
  });
});
