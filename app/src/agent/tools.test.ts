import { describe, expect, it } from "vitest";
import { buildTools, isRejected, realDeviceTargets, type ApprovalDecision } from "./tools";
import { useTopology } from "../editor/topologyStore";

const devices = [
  { name: "r1", vendor: "cisco_ios" },
  { name: "SW-Core", vendor: "arista_eos" },
  { name: "sim1", vendor: "fake" },
  { name: "sim2", vendor: "fake" },
];

describe("realDeviceTargets", () => {
  it("returns nothing for fake-only batches", () => {
    const batches = [{ device: "sim1" }, { device: "sim2" }];
    expect(realDeviceTargets(batches, devices)).toEqual([]);
  });

  it("returns only the real devices from a mixed set, deduplicated", () => {
    const batches = [
      { device: "sim1" },
      { device: "r1" },
      { device: "r1" },
      { device: "SW-Core" },
    ];
    expect(realDeviceTargets(batches, devices)).toEqual(["r1", "SW-Core"]);
  });

  it("matches device names case-insensitively", () => {
    expect(realDeviceTargets([{ device: "SIM1" }], devices)).toEqual([]);
    expect(realDeviceTargets([{ device: "sw-core" }], devices)).toEqual(["sw-core"]);
  });

  it("treats unknown devices as real (conservative)", () => {
    expect(realDeviceTargets([{ device: "ghost" }], devices)).toEqual(["ghost"]);
  });
});

// ---- approval gate ----

function toolsWith(requestApproval: () => Promise<ApprovalDecision>) {
  const executed: unknown[] = [];
  const sidecar = {
    execute: async (batches: unknown) => {
      executed.push(batches);
      return { batches: [] };
    },
  };
  const tools = buildTools({
    sidecar: sidecar as never,
    getTopology: () => ({ devices: [{ name: "sim1", vendor: "fake", tags: [] }], links: [], selected_devices: [] }) as never,
    getStore: () => useTopology.getState(),
    requestApproval,
    isVaultUnlocked: () => true,
    requestUnlock: async () => true,
  });
  return { tools, executed };
}

const configBatch = { batches: [{ device: "sim1", mode: "config", commands: ["hostname x"] }] };

describe("run_commands approval gate", () => {
  it("marks every approval-gated tool sequential so two prompts can't overlap", () => {
    const { tools } = toolsWith(async () => "approve");
    const mode = (n: string) => tools.find((t) => t.name === n)?.executionMode;
    for (const n of ["run_commands", "generate_topology", "remove_items", "relayout"]) {
      expect(mode(n)).toBe("sequential");
    }
  });

  it("does not execute when the run was stopped while the prompt was up", async () => {
    const controller = new AbortController();
    const { tools, executed } = toolsWith(async () => {
      controller.abort(); // user pressed Stop, then the bubble resolved Approve
      return "approve";
    });
    const run = tools.find((t) => t.name === "run_commands")!;
    const result = await run.execute("t1", configBatch as never, controller.signal);
    expect(executed).toHaveLength(0);
    expect(isRejected(result.details)).toBe(true);
  });

  it("executes an approved config batch", async () => {
    const { tools, executed } = toolsWith(async () => "approve");
    const run = tools.find((t) => t.name === "run_commands")!;
    await run.execute("t2", configBatch as never, new AbortController().signal);
    expect(executed).toHaveLength(1);
  });
});
