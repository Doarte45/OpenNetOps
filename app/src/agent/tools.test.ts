import { describe, expect, it } from "vitest";
import { realDeviceTargets } from "./tools";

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
