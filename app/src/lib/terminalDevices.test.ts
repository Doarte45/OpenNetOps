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

  it("offers Start for a stopped GNS3 node", () => {
    const [d] = terminalDevices(
      [{ name: "R1", netops: { vendor: "vyos", mgmt_ip: "", transport: "console", console_host: "h", console_port: 5000 }, gns3: { node_id: "n1" } }],
      { live: true, status: { n1: "stopped" }, busy: {} },
    );
    expect(d).toMatchObject({ unavailable: "The GNS3 node is stopped", startable: "n1", starting: false });
  });
});
