import { beforeEach, describe, expect, it } from "vitest";
import { useTopology } from "../editor/topologyStore";
import { applyCredentialDefaults, vendorOverrides } from "./templateDefaults";

/** A console node as the sidecar's /gns3/import returns it (see backend gns3.py). */
const rawNode = (id: string, name: string, x: number, gns3: Record<string, string>, consolePort: number) => ({
  node_id: id,
  name,
  kind: "router",
  node_type: "qemu",
  x,
  y: 0,
  netops: { vendor: "", mgmt_ip: "", transport: "console", console_host: "10.0.0.5", console_port: consolePort, credential_ref: "" },
  gns3: { project_id: "P", template_id: "T", ...gns3 },
});

function importedDoc() {
  return {
    name: "Lab",
    version: "0.2.0",
    gns3: { server_url: "http://10.0.0.5:3080", project_id: "P", project_name: "Lab" },
    topology: {
      nodes: [
        rawNode("n1", "R1", 0, { node_id: "g1", template_name: "VyOS" }, 5000),
        rawNode("n2", "R2", 100, { node_id: "g2" }, 5002),
      ],
      links: [{ link_id: "L", source: "n1", target: "n2", source_interface: "eth1", target_interface: "eth1" }],
    },
  };
}

describe("GNS3 documents", () => {
  beforeEach(() => {
    useTopology.getState().loadFromJSON(importedDoc(), null);
  });

  it("keeps the project link and node metadata through save and reload", () => {
    const saved = JSON.parse(JSON.stringify(useTopology.getState().toJSON()));
    expect(saved.gns3).toEqual(importedDoc().gns3);
    expect(saved.topology.nodes[0].gns3.node_id).toBe("g1");
    expect(saved.topology.nodes[0].netops.transport).toBe("console");

    useTopology.getState().newProject();
    expect(useTopology.getState().gns3Link).toBeNull();
    useTopology.getState().loadFromJSON(saved, "lab.onops");
    expect(useTopology.getState().gns3Link?.project_id).toBe("P");
    expect(useTopology.getState().nodes[1].gns3?.node_id).toBe("g2");
  });

  it("does not rename GNS3 interfaces when the vendor changes", () => {
    useTopology.getState().updateNetops("n1", { vendor: "cisco_ios" });
    expect(useTopology.getState().links[0].source_interface).toBe("eth1");
  });

  it("pastes copies as new nodes of the same template, not the same GNS3 node", () => {
    const s = useTopology.getState;
    s().setSelection([{ kind: "node", id: "n1" }]);
    s().copySelection();
    s().pasteClipboard(null);
    const copy = s().nodes[s().nodes.length - 1];
    expect(copy.name).not.toBe("R1");
    expect(copy.gns3).toEqual({ project_id: "P", node_id: "", template_id: "T", template_name: "VyOS" });
    expect(copy.netops?.transport).toBe("console");
  });
});

describe("template defaults", () => {
  it("fills remembered credentials only where none is set", () => {
    const doc = importedDoc();
    doc.topology.nodes[1].netops.credential_ref = "mine";
    applyCredentialDefaults(doc, { T: { credential_ref: "lab", vendor: "vyos" } });
    expect(doc.topology.nodes[0].netops.credential_ref).toBe("lab");
    expect(doc.topology.nodes[1].netops.credential_ref).toBe("mine");
  });

  it("sends only vendor choices to the importer", () => {
    expect(vendorOverrides({ T: { vendor: "vyos" }, U: { credential_ref: "x" } })).toEqual({ T: "vyos" });
  });
});
