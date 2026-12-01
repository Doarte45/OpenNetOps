import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTopology, type OnopsNode } from "../editor/topologyStore";
import { SidecarError, type Gns3Template } from "../lib/sidecar";
import { useGns3 } from "./gns3Store";
import { confirmDialog } from "../ui/notify";
import {
  adoptCanvasAsGns3State,
  closeGns3Project,
  flushGns3,
  gns3InterfaceFor,
  installGns3Sync,
  mergeGns3Refresh,
  nodeFromTemplate,
  noteGns3ProjectOpened,
  refreshFromGns3,
  useGns3SyncUi,
} from "./gns3Sync";

vi.mock("../ui/notify", async (actual) => ({ ...(await actual<object>()), confirmDialog: vi.fn(async () => true) }));

const PORTS = ["eth0", "eth1"].map((name, i) => ({ name, adapter_number: i, port_number: 0 }));

const VYOS: Gns3Template = {
  template_id: "T-vyos",
  name: "VyOS",
  category: "router",
  template_type: "qemu",
  builtin: false,
  kind: "router",
  vendor: "vyos",
  vendor_reason: "matched 'vyos'",
};

/** A tiny in-memory GNS3 behind the sidecar client's GNS3 methods. */
function fakeGns3() {
  const calls: string[] = [];
  const nodes = new Map<string, { name: string; x: number; y: number }>();
  const links = new Map<string, string[]>();
  let seq = 0;
  const taken = new Set<string>();
  const client = {
    async gns3Templates() {
      return [VYOS];
    },
    async gns3CreateNode(b: { template_id: string; x: number; y: number; name?: string }) {
      seq += 1;
      const id = `g${seq}`;
      const names = new Set([...nodes.values()].map((n) => n.name));
      let name = b.name ?? `VyOS-${seq}`;
      if (names.has(name)) name = `${name}-dup`;
      nodes.set(id, { name, x: b.x, y: b.y });
      calls.push(`create ${name} ${b.x},${b.y}`);
      return {
        node: {
          node_id: id,
          name,
          kind: "router",
          node_type: "qemu",
          x: b.x - 30 + 32,
          y: b.y - 30 + 32,
          gns3: { project_id: "P", node_id: id, template_id: b.template_id, template_name: "VyOS", width: 60, height: 60, ports: PORTS },
          netops: { vendor: "vyos", mgmt_ip: "", transport: "console", console_host: "10.0.0.5", console_port: 5000 + seq, credential_ref: "" },
        },
        warning: null,
      };
    },
    async gns3UpdateNode(b: { node_id: string; name?: string; x?: number; y?: number }) {
      const n = nodes.get(b.node_id)!;
      if (b.name !== undefined) {
        const clash = [...nodes.entries()].some(([id, o]) => id !== b.node_id && o.name === b.name);
        n.name = clash ? `${b.name}-1` : b.name;
      }
      if (b.x !== undefined) Object.assign(n, { x: b.x, y: b.y });
      calls.push(`update ${b.node_id}${b.name !== undefined ? ` name=${b.name}` : ""}${b.x !== undefined ? ` ${b.x},${b.y}` : ""}`);
      return { name: n.name };
    },
    async gns3DeleteNode(_p: string, id: string) {
      calls.push(`delete-node ${id}`);
      nodes.delete(id);
    },
    async gns3CreateLink(_p: string, a: any, b: any) {
      const ka = `${a.node_id}/${a.adapter_number}`;
      const kb = `${b.node_id}/${b.adapter_number}`;
      if (taken.has(ka) || taken.has(kb)) {
        throw new SidecarError("x", 502, "GNS3 POST /links failed (409): Port is already used");
      }
      taken.add(ka);
      taken.add(kb);
      seq += 1;
      links.set(`L${seq}`, [ka, kb]);
      calls.push(`link ${ka} ${kb}`);
      return { link_id: `L${seq}` };
    },
    async gns3DeleteLink(_p: string, id: string) {
      for (const k of links.get(id) ?? []) taken.delete(k);
      links.delete(id);
      calls.push(`delete-link ${id}`);
    },
    importDoc: null as unknown,
    async gns3Import() {
      return client.importDoc;
    },
  };
  return { client, calls, nodes };
}

let gns3: ReturnType<typeof fakeGns3>;

function linkedDoc(nodes: unknown[] = [], links: unknown[] = []) {
  return {
    name: "Lab",
    gns3: { server_url: "http://10.0.0.5:3080", project_id: "P", project_name: "Lab" },
    topology: { nodes, links },
  };
}

function addPending(name: string, x = 0): string {
  const id = `c-${name}`;
  useTopology.getState().addNode(nodeFromTemplate(VYOS, { id, name, kind: "router", x, y: 0 }));
  return id;
}

const node = (id: string): OnopsNode => useTopology.getState().nodes.find((n) => n.id === id)!;

/** A VyOS node as the sidecar's /gns3/import returns it. */
const gns3Node = (gid: string, name: string, x: number, y = 0, consolePort = 5000) => ({
  node_id: gid,
  name,
  kind: "router",
  node_type: "qemu",
  x,
  y,
  gns3: { project_id: "P", node_id: gid, template_id: "T-vyos", ports: PORTS },
  netops: { vendor: "vyos", mgmt_ip: "", transport: "console", console_host: "h", console_port: consolePort, credential_ref: "" },
});

/** Make obj[method] wait until release(); started() turns true once called. */
function hold<T extends object>(obj: T, method: keyof T) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let started = false;
  const real = obj[method] as (...args: unknown[]) => Promise<unknown>;
  (obj as Record<keyof T, unknown>)[method] = async (...args: unknown[]) => {
    started = true;
    await gate;
    return real(...args);
  };
  return { real, started: () => started, release: () => release() };
}

/** The same project re-imported as a new document (its shadow already for P). */
function reimport() {
  useTopology.getState().loadFromJSON(linkedDoc(), null);
  adoptCanvasAsGns3State();
  useGns3.setState({ link: useTopology.getState().gns3Link });
}

beforeEach(() => {
  gns3 = fakeGns3();
  useTopology.getState().loadFromJSON(linkedDoc(), null);
  adoptCanvasAsGns3State();
  useGns3.setState({
    client: gns3.client as any,
    link: useTopology.getState().gns3Link,
    connectedUrl: "http://10.0.0.5:3080",
    live: true,
  });
  useGns3SyncUi.setState({ issues: [], busy: false });
});

describe("pushing canvas edits to GNS3", () => {
  it("creates an added node from its template and fills in what GNS3 reports", async () => {
    const id = addPending("R1", 100);
    expect(await flushGns3()).toEqual([]);
    // Created at the GNS3 position of the 64px box, then corrected for the
    // real 60px symbol.
    expect(gns3.calls).toEqual(["create R1 100,0", "update g1 102,2"]);
    const n = node(id);
    expect(n.gns3?.node_id).toBe("g1");
    expect(n.gns3?.ports?.map((p) => p.name)).toEqual(["eth0", "eth1"]);
    expect(n.netops?.console_port).toBe(5001);
    expect(n.x).toBe(100); // the canvas doesn't jump
  });

  it("creates links on the first free real port", async () => {
    const a = addPending("R1");
    const b = addPending("R2", 200);
    await flushGns3();
    const s = useTopology.getState();
    expect(gns3InterfaceFor(node(a), s.links)).toEqual({ name: "eth0" });
    s.addLink({ id: "l1", source: a, target: b });
    expect(await flushGns3()).toEqual([]);
    const l = useTopology.getState().links[0];
    expect(l.source_interface).toBe("eth0");
    expect(l.target_interface).toBe("eth0");
    expect(l.gns3_link_id).toBeTruthy();
  });

  it("refuses a link when a node is out of ports", async () => {
    const a = addPending("R1");
    await flushGns3();
    const links = [
      { id: "x", source: a, target: "z", source_interface: "eth0" },
      { id: "y", source: a, target: "z", source_interface: "eth1" },
    ];
    expect(gns3InterfaceFor(node(a), links)?.error).toMatch(/no free interfaces — all 2/);
  });

  it("keeps what worked when something fails, and reports it once", async () => {
    const a = addPending("R1");
    const b = addPending("R2", 200);
    await flushGns3();
    // eth0 is taken in GNS3 by something the canvas doesn't know about.
    await gns3.client.gns3CreateLink("P", { node_id: "g1", adapter_number: 0 }, { node_id: "zz", adapter_number: 0 });
    useTopology.getState().addLink({ id: "l1", source: a, target: b, source_interface: "eth0", target_interface: "eth0" });
    const problems = await flushGns3();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/R1 ↔ R2 not created in GNS3: .*Port is already used/);
    expect(node(a).gns3?.node_id).toBe("g1"); // nodes stay
    expect(useTopology.getState().links).toHaveLength(1); // so does the canvas link
    // Not retried (or re-reported) until the link changes.
    expect(await flushGns3()).toEqual([]);
    useTopology.getState().updateLink("l1", { source_interface: "eth1" });
    expect(await flushGns3()).toEqual([]);
    expect(useTopology.getState().links[0].gns3_link_id).toBeTruthy();
  });

  it("pushes renames and adopts the name GNS3 settles on", async () => {
    const a = addPending("R1");
    addPending("R2", 200);
    await flushGns3();
    useTopology.getState().updateNode(a, { name: "R2" });
    const problems = await flushGns3();
    expect(problems[0]).toMatch(/GNS3 renamed R2 to R2-1/);
    expect(node(a).name).toBe("R2-1");
  });

  it("deletes removed nodes, and undo recreates them", async () => {
    const a = addPending("R1");
    await flushGns3();
    useTopology.getState().removeNodesAndLinks([a], []);
    await flushGns3();
    expect(gns3.calls).toContain("delete-node g1");
    useTopology.getState().undo();
    await flushGns3();
    expect(node(a).gns3?.node_id).not.toBe("g1");
    expect(gns3.nodes.size).toBe(1);
  });

  it("does nothing on a document that isn't linked", async () => {
    useTopology.getState().loadFromJSON({ topology: { nodes: [], links: [] } }, null);
    useTopology.getState().addNode({ id: "n", name: "R9", kind: "router", node_type: "router", x: 0, y: 0 });
    expect(await flushGns3()).toEqual([]);
    expect(gns3.calls).toEqual([]);
  });
});

describe("refresh from GNS3", () => {
  const imported = (extra: unknown[] = [], links: unknown[] = []) =>
    linkedDoc([gns3Node("g1", "R1-renamed", 50, 60, 5009), ...extra], links);

  it("merges GNS3's state while keeping canvas ids and device settings", () => {
    const nodes: OnopsNode[] = [
      {
        id: "c1",
        name: "R1",
        kind: "firewall",
        node_type: "qemu",
        x: 0,
        y: 0,
        gns3: { project_id: "P", node_id: "g1", template_id: "T-vyos" },
        netops: { vendor: "vyos", mgmt_ip: "", transport: "console", credential_ref: "lab" },
      },
      {
        id: "gone",
        name: "Old",
        kind: "router",
        node_type: "qemu",
        x: 0,
        y: 0,
        gns3: { project_id: "P", node_id: "g-deleted" },
      },
      { id: "local", name: "Sketch", kind: "router", node_type: "router", x: 0, y: 0 },
    ];
    const newNode = {
      node_id: "g2",
      name: "PC9",
      kind: "computer",
      node_type: "vpcs",
      x: 0,
      y: 0,
      gns3: { project_id: "P", node_id: "g2" },
    };
    const merged = mergeGns3Refresh(
      nodes,
      [{ id: "old-link", source: "c1", target: "gone", gns3_link_id: "L-old" }],
      imported([newNode], [{ link_id: "L9", gns3_link_id: "L9", source: "g1", target: "g2", source_interface: "eth0" }]),
    );
    const byId = new Map(merged.nodes.map((n) => [n.id, n]));
    expect([...byId.keys()].sort()).toEqual(["c1", "g2", "local"]);
    const r1 = byId.get("c1")!;
    expect(r1.name).toBe("R1-renamed");
    expect(r1.x).toBe(50);
    expect(r1.kind).toBe("firewall"); // the canvas symbol stays
    expect(r1.netops?.credential_ref).toBe("lab");
    expect(r1.netops?.console_port).toBe(5009);
    expect(merged.links).toEqual([
      expect.objectContaining({ id: "L9", source: "c1", target: "g2", gns3_link_id: "L9" }),
    ]);
  });

  it("reads the project, restarts undo history, and syncs from there", async () => {
    gns3.client.importDoc = imported();
    gns3.nodes.set("g1", { name: "R1-renamed", x: 50, y: 60 });
    useTopology.getState().addNode({ id: "tmp", name: "Tmp", kind: "router", node_type: "router", x: 0, y: 0 });
    await refreshFromGns3();
    const s = useTopology.getState();
    expect(s.past).toHaveLength(0);
    expect(s.nodes.map((n) => n.name).sort()).toEqual(["R1-renamed", "Tmp"]);
    // Moving the refreshed node is pushed against the new baseline.
    s.updateNode("g1", { x: 150 });
    await flushGns3();
    expect(useGns3SyncUi.getState().issues.map((i) => i.message)).toEqual([]);
    expect(gns3.calls.at(-1)).toMatch(/^update g1 /);
  });
});

describe("closing projects", () => {
  type Statuses = { name: string; status: string }[];
  function serverWith(statuses: Statuses) {
    const closed: string[] = [];
    Object.assign(gns3.client, {
      gns3Status: async () => statuses.map((s, i) => ({ node_id: `n${i}`, ...s })),
      gns3CloseProject: async (id: string) => void closed.push(id),
    });
    return closed;
  }

  async function leaveProject(statusBefore: string, statuses: Statuses) {
    installGns3Sync();
    const closed = serverWith(statuses);
    noteGns3ProjectOpened("P", statusBefore);
    vi.useFakeTimers();
    try {
      useTopology.getState().loadFromJSON({ topology: { nodes: [], links: [] } }, null);
      await vi.advanceTimersByTimeAsync(1500);
    } finally {
      vi.useRealTimers();
    }
    return closed;
  }

  it.each([
    ["closes a project it opened once the user moves on and nothing runs", "closed", "stopped", ["P"]],
    ["leaves it open when a node is running", "closed", "started", []],
    ["leaves alone a project that was already open before", "opened", "stopped", []],
  ])("%s", async (_case, statusBefore, nodeStatus, closed) => {
    expect(await leaveProject(statusBefore, [{ name: "R1", status: nodeStatus }])).toEqual(closed);
  });

  // Clouds, NATs and built-in switches are always on in GNS3; closing doesn't stop anything.
  const lab = (r1: string) => [
    { name: "Internet", status: "always_on" },
    { name: "SW1", status: "always_on" },
    { name: "R1", status: r1 },
  ];

  it("closes a project it opened when only always-on nodes are up", async () => {
    expect(await leaveProject("closed", lab("stopped"))).toEqual(["P"]);
  });

  it("closes without asking when only always-on nodes are up", async () => {
    const closed = serverWith(lab("stopped"));
    vi.mocked(confirmDialog).mockClear();
    await expect(closeGns3Project("P", "Lab")).resolves.toBe(true);
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(closed).toEqual(["P"]);
  });

  it("warns only about the nodes closing really stops", async () => {
    const closed = serverWith(lab("started"));
    const ask = vi.mocked(confirmDialog);
    ask.mockClear();
    await expect(closeGns3Project("P", "Lab")).resolves.toBe(true);
    expect(ask.mock.calls.map(([o]) => o.message)).toEqual(["GNS3 stops its running nodes: R1."]);
    expect(closed).toEqual(["P"]);
  });
});

describe("reopening a saved GNS3 topology", () => {
  const n = gns3Node;
  const l = (id: string, a: string, b: string, ai = "eth1", bi = "eth1") => ({
    link_id: id,
    gns3_link_id: id,
    source: a,
    target: b,
    source_interface: ai,
    target_interface: bi,
  });

  it("keeps edits made while disconnected, takes GNS3's changes, and lets GNS3 win conflicts", async () => {
    installGns3Sync();
    Object.assign(gns3.client, { gns3Projects: async () => [{ project_id: "P", name: "Lab", status: "opened" }] });
    // As imported (and last synced).
    const before = linkedDoc(
      [n("g1", "R1", 0), n("g2", "R2", 100), n("g3", "R3", 200), n("g4", "R4", 300), n("g5", "R5", 400)],
      [l("L1", "g1", "g2"), l("L2", "g3", "g4")],
    );
    useTopology.getState().loadFromJSON(before, null);
    adoptCanvasAsGns3State();
    for (const id of ["g1", "g2", "g3", "g4", "g5", "g6"]) gns3.nodes.set(id, { name: id, x: 0, y: 0 });

    // Disconnected: edit the canvas, then save.
    useGns3.setState({ live: false });
    const s = useTopology.getState;
    s().updateNode("g1", { x: 50 }); // canvas-only move
    s().updateNode("g3", { x: 210 }); // also moved in GNS3 -> conflict
    s().removeNodesAndLinks(["g4"], []); // canvas-only delete (drops L2 too)
    s().removeNodesAndLinks([], ["L1"]); // canvas-only link delete
    const saved = JSON.parse(JSON.stringify(s().toJSON()));
    expect(saved.gns3.baseline.nodes.g1).toEqual({ node_id: "g1", name: "R1", x: 0, y: 0 });

    // Meanwhile in GNS3: R2 renamed, R3 moved, R5 deleted, R6 added.
    gns3.client.importDoc = linkedDoc(
      [n("g1", "R1", 0), n("g2", "R2-gui", 100), n("g3", "R3", 250), n("g4", "R4", 300), n("g6", "R6", 500)],
      [l("L1", "g1", "g2"), l("L2", "g3", "g4")],
    );

    // Reopen and reconnect.
    s().loadFromJSON(saved, "lab.onops");
    useGns3.setState({ live: true });
    await refreshFromGns3();
    await flushGns3();

    const byId = new Map(s().nodes.map((x) => [x.id, x]));
    expect([...byId.keys()].sort()).toEqual(["g1", "g2", "g3", "g6"]);
    expect(byId.get("g1")!.x).toBe(50); // your move stayed...
    expect(gns3.calls).toContain("update g1 50,0"); // ...and went to GNS3
    expect(byId.get("g2")!.name).toBe("R2-gui"); // GNS3's rename came in
    expect(byId.get("g3")!.x).toBe(250); // conflict: GNS3 wins
    expect(gns3.calls).toContain("delete-node g4"); // your delete went to GNS3
    expect(s().links).toHaveLength(0);
    expect(gns3.calls).toContain("delete-link L1");
    const notes = useGns3SyncUi.getState().issues.map((i) => i.message);
    expect(notes).toEqual(["R3 was moved in both places; kept its GNS3 position."]);
  });
});

describe("switching documents mid-sync", () => {
  it("drops a reconcile's results when another document is opened while a GNS3 call is in flight", async () => {
    addPending("R1", 100);
    const create = hold(gns3.client, "gns3CreateNode");
    const pending = flushGns3();
    await expect.poll(create.started).toBe(true);
    reimport();

    create.release();
    await pending;
    // Nothing from the old run reached the new document...
    expect(useTopology.getState().nodes).toEqual([]);
    expect(gns3.calls).toEqual(["create R1 100,0"]);
    // ...nor its shadow: otherwise the next sync would see the old canvas
    // node as "removed" and delete it from GNS3.
    expect(await flushGns3()).toEqual([]);
    expect(gns3.calls).toEqual(["create R1 100,0"]);
  });
});

describe("refresh across a document switch", () => {
  it("doesn't merge a refresh into a document opened while it was reading GNS3", async () => {
    gns3.client.importDoc = linkedDoc([gns3Node("g1", "FromOldRefresh", 0)]);
    const imp = hold(gns3.client, "gns3Import");
    const first = refreshFromGns3();
    await expect.poll(imp.started).toBe(true);
    reimport();

    // A refresh for the new document isn't folded into the stale one.
    gns3.client.gns3Import = imp.real as typeof gns3.client.gns3Import;
    const second = refreshFromGns3();
    expect(second).not.toBe(first);
    await second;
    const afterSecond = useTopology.getState().nodes.map((n) => n.name);

    imp.release();
    await first;
    // The stale refresh changed nothing on top of the new document's own.
    expect(useTopology.getState().nodes.map((n) => n.name)).toEqual(afterSecond);
    expect(useGns3SyncUi.getState().busy).toBe(false);
  });
});
