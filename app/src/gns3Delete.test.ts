// @vitest-environment jsdom
// Deleting nodes that exist in GNS3: the editor's removal waits on the GNS3
// confirm dialog. Lives above the feature folders because it spans both.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeSelectionAfter } from "./editor/removeSelection";
import { useTopology, type OnopsNode } from "./editor/topologyStore";
import { confirmGns3Removal } from "./gns3/gns3Sync";
import { useNotifications } from "./ui/notify";

const node = (id: string, inGns3: boolean): OnopsNode => ({
  id,
  name: id,
  kind: "router",
  node_type: "qemu",
  x: 0,
  y: 0,
  ...(inGns3 ? { gns3: { project_id: "P", node_id: `g-${id}`, template_id: "T", template_name: "VyOS", width: 60, height: 60, ports: [] } } : {}),
});

const pending = () => useNotifications.getState().confirms;

beforeEach(() => {
  useTopology.getState().newProject();
  useTopology.setState({
    nodes: [node("R1", true), node("Local", false)],
    gns3Link: { server_url: "http://gns3", project_id: "P" },
  });
});
afterEach(() => pending().forEach((c) => c.resolve(false)));

describe("confirmGns3Removal", () => {
  it("agrees without asking when no node exists in GNS3", async () => {
    await expect(confirmGns3Removal(["Local"])).resolves.toBe(true);
    expect(pending()).toHaveLength(0);
  });

  it("agrees without asking on a topology not linked to GNS3", async () => {
    useTopology.setState({ gns3Link: null });
    await expect(confirmGns3Removal(["R1"])).resolves.toBe(true);
    expect(pending()).toHaveLength(0);
  });

  it("asks in a dialog naming the GNS3 nodes, and waits for the answer", async () => {
    const answer = confirmGns3Removal(["R1", "Local"]);
    expect(pending()).toHaveLength(1);
    expect(pending()[0]).toMatchObject({ title: "Delete R1 from the GNS3 project too?", danger: true });
    pending()[0].resolve(false);
    await expect(answer).resolves.toBe(false);
  });

  it("deletes the selection only after the user agrees", async () => {
    useTopology.getState().setSelection([{ kind: "node", id: "R1" }]);
    const done = removeSelectionAfter(confirmGns3Removal, useTopology.getState().removeSelected);
    await Promise.resolve();
    expect(useTopology.getState().nodes.map((n) => n.id)).toEqual(["R1", "Local"]);
    pending()[0].resolve(true);
    await done;
    expect(useTopology.getState().nodes.map((n) => n.id)).toEqual(["Local"]);
  });
});
