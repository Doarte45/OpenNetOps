import { beforeEach, describe, expect, it } from "vitest";
import { useTopology, type OnopsNode } from "../editor/topologyStore";
import { deriveReadiness } from "../editor/readiness";
import { applyCredentialDefaults, vendorOverrides } from "./templateDefaults";

// Shape of what the sidecar's /gns3/import returns (see backend gns3.py).
function importedDoc() {
  return {
    name: "Lab",
    version: "0.2.0",
    gns3: { server_url: "http://10.0.0.5:3080", project_id: "P", project_name: "Lab" },
    topology: {
      nodes: [
        {
          node_id: "n1",
          name: "R1",
          kind: "router",
          node_type: "qemu",
          x: 0,
          y: 0,
          netops: {
            vendor: "",
            mgmt_ip: "",
            transport: "console",
            console_host: "10.0.0.5",
            console_port: 5000,
            credential_ref: "",
          },
          gns3: { project_id: "P", node_id: "g1", template_id: "T", template_name: "VyOS" },
        },
        {
          node_id: "n2",
          name: "R2",
          kind: "router",
          node_type: "qemu",
          x: 100,
          y: 0,
          netops: {
            vendor: "",
            mgmt_ip: "",
            transport: "console",
            console_host: "10.0.0.5",
            console_port: 5002,
            credential_ref: "",
          },
          gns3: { project_id: "P", node_id: "g2", template_id: "T" },
        },
      ],
      links: [
        { link_id: "L", source: "n1", target: "n2", source_interface: "eth1", target_interface: "eth1" },
      ],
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

describe("console readiness", () => {
  const node = (netops: OnopsNode["netops"]): OnopsNode => ({
    id: "x",
    name: "X",
    kind: "router",
    node_type: "qemu",
    x: 0,
    y: 0,
    netops,
  });

  it("needs no management IP, and a missing credential is soft where the console may have no login", () => {
    const r = deriveReadiness(
      node({ vendor: "cisco_ios", mgmt_ip: "", transport: "console", console_host: "h", console_port: 5000 }),
      [],
    );
    expect(r.status).toBe("console_no_credential");
    expect(r.operable).toBe(true);
  });

  it("requires a credential for an OS whose console always asks for a login", () => {
    const r = deriveReadiness(
      node({ vendor: "vyos", mgmt_ip: "", transport: "console", console_host: "h", console_port: 5000 }),
      [{ severity: "warning", code: "missing_credential", message: "R: vyos consoles always ask for a login; assign a credential.", node_name: "X" } as never],
    );
    expect(r.status).toBe("missing_credential");
    expect(r.operable).toBe(false);
    expect(r.reasons).toHaveLength(1);
  });

  it("is ready with a credential, and VPCS needs none", () => {
    const base = { mgmt_ip: "", transport: "console" as const, console_host: "h", console_port: 5000 };
    expect(deriveReadiness(node({ ...base, vendor: "vyos", credential_ref: "lab" }), []).status).toBe("ready");
    expect(deriveReadiness(node({ ...base, vendor: "vpcs" }), []).status).toBe("ready");
  });

  it("flags a missing console address", () => {
    const r = deriveReadiness(node({ vendor: "vpcs", mgmt_ip: "", transport: "console" }), []);
    expect(r.status).toBe("missing_console");
    expect(r.operable).toBe(false);
  });

  it("still requires an IP and credential over SSH", () => {
    expect(deriveReadiness(node({ vendor: "vyos", mgmt_ip: "" }), []).status).toBe("missing_credential");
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

describe("credential names the vault doesn't have", () => {
  const n = (credential_ref: string): OnopsNode => ({
    id: "x",
    name: "X",
    kind: "router",
    node_type: "qemu",
    x: 0,
    y: 0,
    netops: { vendor: "vyos", mgmt_ip: "", transport: "console", console_host: "h", console_port: 1, credential_ref },
  });

  it("can't be judged while the vault is locked", () => {
    expect(deriveReadiness(n("lab"), [], null).status).toBe("ready");
  });

  it("are flagged once it's unlocked", () => {
    const r = deriveReadiness(n("lab"), [], ["other"]);
    expect(r.status).toBe("missing_credential");
    expect(r.reasons[0]).toMatch(/"lab" isn't in the vault/);
    expect(deriveReadiness(n("lab"), [], ["lab"]).status).toBe("ready");
  });
});
