import { beforeEach, describe, expect, it } from "vitest";
import { saveSimConfig } from "./simConfig";
import { useTopology } from "./topologyStore";

const s = useTopology.getState;
const netops = (id = "r1") => s().nodes.find((n) => n.id === id)?.netops;
const OLD = ["set system host-name old"];
const NEW = ["set system host-name new"];

function addRouter(id: string, sim_config?: string[]) {
  s().addNode({
    id,
    name: id.toUpperCase(),
    kind: "router",
    node_type: "router",
    x: 0,
    y: 0,
    netops: { vendor: "vyos", mgmt_ip: "", simulated: true, ...(sim_config ? { sim_config } : {}) },
  });
}

/** Move another node: an edit that has nothing to do with R1. */
function moveOther(x: number) {
  s().beginHistoryEntry();
  s().updateNodePositions([{ id: "other", x, y: 0 }]);
}

describe("a commit on a Simulated device is not an undo step", () => {
  beforeEach(() => {
    s().newProject();
    addRouter("other");
    addRouter("r1", OLD);
  });

  it("survives undoing and redoing earlier, unrelated edits", () => {
    moveOther(10);
    moveOther(20);
    const steps = s().past.length;
    saveSimConfig("R1", NEW);
    expect(s().past.length).toBe(steps);
    s().undo();
    s().undo();
    expect(s().nodes.find((n) => n.id === "other")?.x).toBe(0);
    expect(netops()?.sim_config).toEqual(NEW);
    s().redo();
    s().redo();
    expect(s().nodes.find((n) => n.id === "other")?.x).toBe(20);
    expect(netops()?.sim_config).toEqual(NEW);
  });

  it("survives a redo of edits undone before the commit", () => {
    moveOther(10);
    s().undo();
    saveSimConfig("R1", NEW);
    s().redo();
    expect(netops()?.sim_config).toEqual(NEW);
  });

  it("leaves other Devices' configurations alone", () => {
    moveOther(10);
    saveSimConfig("R1", NEW);
    s().undo();
    expect(netops("other")?.sim_config).toBeUndefined();
  });

  it("comes back with a deleted Device, however far back undo goes", () => {
    moveOther(10);
    saveSimConfig("R1", NEW);
    s().removeNode("r1");
    s().undo();
    expect(netops()?.sim_config).toEqual(NEW);
    s().undo();
    expect(netops()?.sim_config).toEqual(NEW);
  });

  it("comes back when the add of the Device is undone and redone", () => {
    saveSimConfig("R1", NEW);
    s().undo();
    expect(netops()).toBeUndefined();
    s().redo();
    expect(netops()?.sim_config).toEqual(NEW);
  });

  it("stays with its Vendor: another Vendor never gets it, undo of the change does", () => {
    moveOther(10);
    saveSimConfig("R1", NEW);
    s().updateNetops("r1", { vendor: "cisco_ios" });
    expect(netops()?.sim_config).toBeUndefined();
    const ios = ["hostname R1"];
    saveSimConfig("R1", ios);
    s().undo();
    expect(netops()).toMatchObject({ vendor: "vyos", sim_config: NEW });
    s().undo();
    expect(netops()).toMatchObject({ vendor: "vyos", sim_config: NEW });
    s().redo();
    s().redo();
    expect(netops()).toMatchObject({ vendor: "cisco_ios", sim_config: ios });
  });

  it("restores the configuration a Vendor change dropped, with no commit since", () => {
    s().updateNetops("r1", { vendor: "cisco_ios" });
    s().updateNetops("r1", { vendor: "vyos" });
    expect(netops()?.sim_config).toBeUndefined();
    s().undo();
    s().undo();
    expect(netops()?.sim_config).toEqual(OLD);
  });

  it("is kept while the Device is not simulated, and across undoing that", () => {
    moveOther(10);
    saveSimConfig("R1", NEW);
    s().updateNetops("r1", { simulated: undefined });
    s().undo();
    expect(netops()).toMatchObject({ simulated: true, sim_config: NEW });
    s().redo();
    expect(netops()?.simulated).toBeUndefined();
    s().updateNetops("r1", { simulated: true });
    expect(netops()?.sim_config).toEqual(NEW);
  });

  it("is kept when undo goes back to before the Device was simulated", () => {
    s().updateNetops("r1", { simulated: undefined });
    s().updateNetops("r1", { simulated: true });
    saveSimConfig("R1", NEW);
    s().undo();
    expect(netops()?.simulated).toBeUndefined();
    s().updateNetops("r1", { simulated: true });
    expect(netops()?.sim_config).toEqual(NEW);
  });

  it("is not written to a GNS3 node the Device was, before undo", () => {
    s().beginHistoryEntry();
    s().updateNode("r1", {
      gns3: { project_id: "p", node_id: "g1" },
      netops: { vendor: "vyos", mgmt_ip: "", transport: "console" },
    });
    s().undo();
    saveSimConfig("R1", NEW);
    s().redo();
    expect(netops()?.sim_config).toBeUndefined();
  });
});
