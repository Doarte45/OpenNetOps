import { describe, expect, it } from "vitest";
import { isOperationRecord } from "./operationRecord";

const base = {
  id: "op-1",
  topologyPath: "/tmp/lab.onops",
  startedAt: 1,
  durationMs: 2,
  source: "agent",
  request: "show version",
  approval: "approved",
  devices: ["R1"],
  status: "ok",
  batches: [],
};

describe("isOperationRecord", () => {
  it.each(["agent", "quick_action", "state_check"])("accepts source %s", (source) => {
    expect(isOperationRecord({ ...base, source })).toBe(true);
  });

  it("accepts the shape stateCheckStore records", () => {
    expect(
      isOperationRecord({
        ...base,
        source: "state_check",
        request: "Check state",
        approval: "not_required",
        status: "partial",
        batches: [{ device: "R1", mode: "show", ok: false, error: "x", results: [] }],
      }),
    ).toBe(true);
  });

  it("rejects unknown sources and malformed records", () => {
    expect(isOperationRecord({ ...base, source: "other" })).toBe(false);
    expect(isOperationRecord({ ...base, source: undefined })).toBe(false);
    expect(isOperationRecord({ ...base, status: "weird" })).toBe(false);
    expect(isOperationRecord({ ...base, batches: "nope" })).toBe(false);
    expect(isOperationRecord({ ...base, error: 5 })).toBe(false);
    expect(isOperationRecord(null)).toBe(false);
  });
});
