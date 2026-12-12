import { describe, expect, it } from "vitest";
import { inferKindFromNodeType, migrateSavedKind } from "./savedKinds";
import { parseDocument } from "./topologyStore";

describe("migrateSavedKind", () => {
  it("turns a VPCS node into a Computer running VPCS", () => {
    expect(migrateSavedKind("vpcs", { vendor: "linux", mgmt_ip: "" }, null)).toEqual({
      kind: "computer",
      netops: { vendor: "vpcs", mgmt_ip: "" },
    });
    expect(migrateSavedKind("vpcs", { vendor: "linux" }, "VPCS")).toEqual({
      kind: "computer",
      netops: { vendor: "vpcs" },
    });
  });

  it("keeps Linux on a VPCS node linked to a real Linux template", () => {
    expect(migrateSavedKind("vpcs", { vendor: "linux" }, "Alpine Linux")).toEqual({
      kind: "computer",
      netops: { vendor: "linux" },
    });
  });

  it("keeps a Vendor the user chose", () => {
    expect(migrateSavedKind("vpcs", { vendor: "vyos" }, null).netops).toEqual({ vendor: "vyos" });
  });

  it("turns a retired `fake` Device into a Simulated device that suits its Kind", () => {
    const fake = { vendor: "fake", mgmt_ip: "10.0.0.1", tags: ["core"] };
    expect(migrateSavedKind("router", fake, null).netops).toEqual({ ...fake, vendor: "vyos", simulated: true });
    expect(migrateSavedKind("computer", fake, null).netops).toEqual({ ...fake, vendor: "vpcs", simulated: true });
    expect(migrateSavedKind("vpcs", fake, null)).toEqual({
      kind: "computer",
      netops: { ...fake, vendor: "vpcs", simulated: true },
    });
  });

  it("turns a retired `fake` switch, hub, cloud or NAT into an unmanaged node", () => {
    for (const kind of ["switch", "hub", "cloud", "nat"]) {
      expect(migrateSavedKind(kind, { vendor: "fake" }, null).netops).toBeUndefined();
    }
  });

  it("leaves current Kinds alone", () => {
    const netops = { vendor: "linux" };
    expect(migrateSavedKind("computer", netops, null)).toEqual({ kind: "computer", netops });
  });
});

describe("inferKindFromNodeType", () => {
  it("reads an old VPCS node_type as a Computer", () => {
    expect(inferKindFromNodeType("vpcs")).toBe("computer");
    expect(inferKindFromNodeType(undefined)).toBe("router");
  });
  it("reads a GNS3 hub as a Hub and a firewall as a Firewall, not an ASA", () => {
    expect(inferKindFromNodeType("ethernet_hub")).toBe("hub");
    expect(inferKindFromNodeType("firewall")).toBe("firewall");
  });
});

describe("opening a file saved with the VPCS Kind", () => {
  it("loads it as a Computer running VPCS", () => {
    const { nodes } = parseDocument({
      topology: {
        nodes: [{ id: "pc", name: "PC1", kind: "vpcs", node_type: "vpcs", netops: { vendor: "linux", mgmt_ip: "" } }],
      },
    });
    expect(nodes[0]).toMatchObject({ kind: "computer", netops: { vendor: "vpcs" } });
  });
});
