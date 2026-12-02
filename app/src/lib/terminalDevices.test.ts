import { describe, expect, it } from "vitest";
import { terminalDevices } from "./terminalDevices";

describe("terminalDevices", () => {
  it("lists Devices with their transport and why one can't be opened", () => {
    const out = terminalDevices([
      { name: "R1", netops: { vendor: "vyos", mgmt_ip: "", simulated: true } },
      { name: "R2", netops: { vendor: "vyos", mgmt_ip: "" } },
      { name: "PC1", netops: { vendor: "vpcs", mgmt_ip: "" } },
      { name: "WIN", netops: { vendor: "windows", mgmt_ip: "10.0.0.5" } },
      { name: "SW1" },
    ]);
    expect(out.map((d) => [d.name, d.transport, d.unavailable])).toEqual([
      ["R1", "simulated", undefined],
      ["R2", "ssh", "No management IP"],
      ["PC1", "console", "No console port"],
      ["WIN", "ssh", "Diagram-only OS: nothing can connect to it"],
    ]);
  });
});
