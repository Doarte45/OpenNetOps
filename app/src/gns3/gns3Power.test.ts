import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmDialog } from "../ui/notify";
import type { Gns3NodeActionResult } from "../lib/sidecar";
import { useGns3SyncUi } from "./gns3Issues";
import {
  gns3PowerCommands,
  gns3PowerTargets,
  projectPowerTargets,
  runGns3Power,
  runGns3PowerAll,
  selectionPowerTargets,
  useGns3,
} from "./gns3Store";

vi.mock("../ui/notify", async (actual) => ({ ...(await actual<object>()), confirmDialog: vi.fn(async () => true) }));

const link = { server_url: "http://10.0.0.5:3080", project_id: "P", project_name: "Lab" };
const STATUS = { r1: "stopped", r2: "suspended", r3: "started", cloud: "always_on", gone: null };
const NAMES: Record<string, string> = { r1: "R1", r2: "R2", r3: "R3", cloud: "Cloud", gone: "Gone" };

function device(id: string, nodeId: string) {
  return { id, gns3: { node_id: nodeId } } as never;
}

/** A sidecar whose node actions fail for the node ids in `failing`. */
function client(failing: string[] = []) {
  const gns3NodeAction = vi.fn(async (_p: string, _a: string, ids?: string[]): Promise<Gns3NodeActionResult> => ({
    nodes: Object.entries(STATUS).map(([node_id, status]) => ({ node_id, name: NAMES[node_id], status })),
    failures: (ids ?? []).filter((id) => failing.includes(id)).map((node_id) => ({ node_id, error: "no image" })),
  }));
  return { gns3NodeAction };
}

function connect(c = client()) {
  useGns3.setState({ client: c as never, link, live: true, status: { ...STATUS }, busy: {}, error: null });
  return c;
}

beforeEach(() => {
  vi.mocked(confirmDialog).mockClear().mockResolvedValue(true);
  useGns3SyncUi.setState({ issues: [] });
});

describe("gns3PowerTargets", () => {
  it("starts stopped or paused nodes and stops running ones, skipping always-on and unknown", () => {
    expect(gns3PowerTargets(Object.keys(STATUS), STATUS)).toEqual({ start: ["r1", "r2"], running: ["r3"] });
  });

  it("offers nothing while disconnected", () => {
    connect();
    useGns3.setState({ live: false });
    expect(projectPowerTargets()).toEqual({ start: [], running: [] });
  });
});

describe("selectionPowerTargets", () => {
  it("counts only selected nodes that exist in GNS3", () => {
    connect();
    const shape = { id: "box", shape: { type: "rect" }, gns3: { node_id: "r2" } } as never;
    const nodes = [device("A", "r1"), device("B", "r3"), device("C", ""), device("D", "cloud"), shape, device("E", "r2")];
    const selection = ["A", "B", "C", "D", "box"].map((id) => ({ kind: "node" as const, id }));
    expect(selectionPowerTargets(nodes, selection)).toEqual({ start: ["r1"], running: ["r3"] });
  });
});

describe("runGns3Power", () => {
  it("starts without asking and reports each node that failed by name", async () => {
    const c = connect(client(["r2"]));
    await runGns3PowerAll("start");
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(c.gns3NodeAction).toHaveBeenCalledWith("P", "start", ["r1", "r2"]);
    expect(useGns3SyncUi.getState().issues.map((i) => i.message)).toEqual(["Couldn't start R2: no image"]);
    expect(useGns3.getState().busy).toEqual({});
  });

  it("stops a single selected node without asking", async () => {
    const c = connect();
    await runGns3Power("stop", ["r3"]);
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(c.gns3NodeAction).toHaveBeenCalledOnce();
  });

  it("asks before stopping all, and does nothing when declined", async () => {
    const c = connect();
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const onGo = vi.fn();
    await runGns3PowerAll("stop", onGo);
    expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ title: "Stop all running GNS3 nodes?" }));
    expect(c.gns3NodeAction).not.toHaveBeenCalled();
    expect(onGo).not.toHaveBeenCalled();
  });

  it("stops the nodes running once confirmed, not the ones running when asked", async () => {
    const c = connect();
    vi.mocked(confirmDialog).mockImplementation(async () => {
      useGns3.setState({ status: { ...STATUS, r1: "started" } }); // a poll lands meanwhile
      return true;
    });
    await runGns3PowerAll("stop");
    expect(c.gns3NodeAction).toHaveBeenCalledWith("P", "stop", ["r1", "r3"]);
  });

  it("asks before reloading several selected nodes", async () => {
    const c = connect();
    await runGns3Power("reload", ["r1", "r3"]);
    expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ title: "Reload 2 GNS3 nodes?" }));
    expect(c.gns3NodeAction).toHaveBeenCalledWith("P", "reload", ["r1", "r3"]);
  });

  it("reports a request that failed outright", async () => {
    const c = connect();
    c.gns3NodeAction.mockRejectedValueOnce(new Error("sidecar gone"));
    await runGns3Power("start", ["r1"]);
    expect(useGns3SyncUi.getState().issues.map((i) => i.message)).toEqual(["Couldn't start GNS3 nodes: sidecar gone"]);
  });
});

describe("gns3PowerCommands", () => {
  it("has no entries when the canvas isn't linked to GNS3", () => {
    useGns3.setState({ link: null });
    expect(gns3PowerCommands()).toEqual([]);
  });

  it("disables Stop all when nothing is running", () => {
    connect();
    useGns3.setState({ status: { r1: "stopped" } });
    expect(gns3PowerCommands().map((c) => [c.id, c.disabled])).toEqual([
      ["gns3.startAll", false],
      ["gns3.stopAll", true],
    ]);
  });
});
