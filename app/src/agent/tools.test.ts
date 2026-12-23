import { describe, expect, it } from "vitest";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { buildTools, isRejected, type ApprovalDecision } from "./tools";
import { fakeRunner, ok, type FakeRunnerOptions } from "./fakeRunner";
import { useTopology } from "../editor/topologyStore";
import { batchesFromResult, toolCardStatus } from "./ToolCard";

// ---- approval gate ----

function toolsWith(
  requestApproval: () => Promise<ApprovalDecision>,
  answer?: FakeRunnerOptions["answer"],
) {
  const devices = [{ name: "sim1", vendor: "vyos", mgmt_ip: "", tags: [], simulated: true as const }];
  const { runner, calls } = fakeRunner({ devices, isVaultUnlocked: () => true, requestApproval, answer });
  const tools = buildTools({
    sidecar: {} as never,
    runner,
    getTopology: () => ({ devices, links: [], selected_devices: [] }),
    getStore: () => useTopology.getState(),
    requestApproval,
  });
  return { tools, executed: calls.executed, records: calls.records };
}

const configBatch = { batches: [{ device: "sim1", mode: "config", commands: ["hostname x"] }] };

describe("run_commands approval gate", () => {
  it("marks every approval-gated tool sequential so two prompts can't overlap", () => {
    const { tools } = toolsWith(async () => "approve");
    const mode = (n: string) => tools.find((t) => t.name === n)?.executionMode;
    for (const n of ["run_commands", "generate_topology", "add_nodes", "remove_items", "relayout", "arrange_nodes"]) {
      expect(mode(n)).toBe("sequential");
    }
  });

  it("does not execute when the run was stopped while the prompt was up", async () => {
    const controller = new AbortController();
    const { tools, executed } = toolsWith(async () => {
      controller.abort(); // user pressed Stop, then the bubble resolved Approve
      return "approve";
    });
    const run = tools.find((t) => t.name === "run_commands")!;
    const result = await run.execute("t1", configBatch as never, controller.signal);
    expect(executed).toHaveLength(0);
    expect(isRejected(result.details)).toBe(true);
  });

  it("executes an approved config batch", async () => {
    const { tools, executed } = toolsWith(async () => "approve");
    const run = tools.find((t) => t.name === "run_commands")!;
    const result = await run.execute("t2", configBatch as never, new AbortController().signal);
    expect(executed).toHaveLength(1);
    // The chat card reads the per-device results from `details`.
    expect(batchesFromResult(result.details, "")).toEqual([
      { device: "sim1", mode: "config", ok: true, error: null, results: [expect.objectContaining({ command: "hostname x" })] },
    ]);
  });
});

describe("run_commands results", () => {
  it("fails the tool call when the sidecar itself fails", async () => {
    const { tools, records } = toolsWith(async () => "approve", () => {
      throw new Error("sidecar unreachable");
    });
    const run = tools.find((t) => t.name === "run_commands")!;
    const batches = { batches: [{ device: "sim1", mode: "show", commands: ["show version"] }] };
    await expect(run.execute("t3", batches as never, new AbortController().signal)).rejects.toThrow(
      "sidecar unreachable",
    );
    expect(records[0]).toMatchObject({ source: "agent", status: "failed", error: "sidecar unreachable" });
  });

  it("returns a failed device as a result, not a tool error", async () => {
    const { tools } = toolsWith(async () => "approve", (b) => ({ ...ok(b), ok: false, error: "auth failed", results: [] }));
    const run = tools.find((t) => t.name === "run_commands")!;
    const batches = { batches: [{ device: "sim1", mode: "show", commands: ["show version"] }] };
    const result = await run.execute("t4", batches as never, new AbortController().signal);
    const card = toolCardStatus("run_commands", { details: result.details, content: result.content });
    expect(card).toMatchObject({ state: "failed", failed: 1, rejected: false });
  });
});

// ---- layout from an image ----

/** The topology from a reference sketch (three routers in a triangle, each
 *  with a cloud and a switch + PC hanging off it), as the agent would send it
 *  after reading the image: positions are estimated image pixels. */
const sketch = {
  name: "triangle",
  nodes: [
    { name: "CCHQAccess", kind: "cloud", position: { x: 568, y: 100 } },
    { name: "HQ", kind: "router", position: { x: 570, y: 213 } },
    { name: "SW-HQ", kind: "switch", position: { x: 370, y: 213 } },
    { name: "PC2", kind: "computer", position: { x: 183, y: 210 } },
    { name: "Branch1", kind: "router", position: { x: 405, y: 455 } },
    { name: "SW-B1", kind: "switch", position: { x: 220, y: 455 } },
    { name: "PC1", kind: "computer", position: { x: 44, y: 450 } },
    { name: "CCBranch1Access", kind: "cloud", position: { x: 403, y: 608 } },
    { name: "Branch2", kind: "router", position: { x: 720, y: 455 } },
    { name: "SW-B2", kind: "switch", position: { x: 890, y: 460 } },
    { name: "PC3", kind: "computer", position: { x: 1065, y: 460 } },
    { name: "CCBranch2Access", kind: "cloud", position: { x: 722, y: 610 } },
  ],
  links: [
    ["HQ", "CCHQAccess"], ["HQ", "SW-HQ"], ["SW-HQ", "PC2"],
    ["HQ", "Branch1"], ["HQ", "Branch2"], ["Branch1", "Branch2"],
    ["Branch1", "SW-B1"], ["SW-B1", "PC1"], ["Branch1", "CCBranch1Access"],
    ["Branch2", "SW-B2"], ["SW-B2", "PC3"], ["Branch2", "CCBranch2Access"],
  ].map(([source, target]) => ({ source, target })),
};

function centreOf(name: string) {
  const n = useTopology.getState().nodes.find((x) => x.name === name)!;
  return { x: n.x + 32, y: n.y + 32 };
}

describe("generate_topology with image positions", () => {
  it("keeps the sketch's shape on the canvas", async () => {
    useTopology.getState().newProject();
    const { tools } = toolsWith(async () => "approve");
    await tools.find((t) => t.name === "generate_topology")!.execute("t", sketch as never);

    const nodes = useTopology.getState().nodes;
    expect(nodes).toHaveLength(12);
    expect(useTopology.getState().links).toHaveLength(12);

    const hq = centreOf("HQ"), b1 = centreOf("Branch1"), b2 = centreOf("Branch2");
    // Triangle: HQ on top, between the two branches; branches level.
    expect(hq.y).toBeLessThan(b1.y - 100);
    expect(Math.abs(b1.y - b2.y)).toBeLessThan(5);
    expect(hq.x).toBeGreaterThan(b1.x);
    expect(hq.x).toBeLessThan(b2.x);
    // Satellites on the same side as in the sketch.
    expect(centreOf("CCHQAccess").y).toBeLessThan(hq.y);
    expect(centreOf("PC1").x).toBeLessThan(centreOf("SW-B1").x);
    expect(centreOf("SW-B1").x).toBeLessThan(b1.x);
    expect(centreOf("PC3").x).toBeGreaterThan(centreOf("SW-B2").x);
    expect(centreOf("CCBranch2Access").y).toBeGreaterThan(b2.y);

    // No two nodes overlap.
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const d = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y);
        expect(d).toBeGreaterThan(120);
      }
    }
  });

  it("falls back to automatic layout without positions", async () => {
    useTopology.getState().newProject();
    const { tools } = toolsWith(async () => "approve");
    const plain = { ...sketch, nodes: sketch.nodes.map(({ position: _p, ...n }) => n) };
    await tools.find((t) => t.name === "generate_topology")!.execute("t", plain as never);
    expect(useTopology.getState().nodes).toHaveLength(12);
  });
});

describe("Simulated devices from the agent's diagram tools", () => {
  const netopsOf = (name: string) => useTopology.getState().nodes.find((n) => n.name === name)?.netops;
  const addNodes = async (nodes: object[]) => {
    useTopology.getState().newProject();
    const { tools } = toolsWith(async () => "approve");
    await tools.find((t) => t.name === "add_nodes")!.execute("t", { nodes } as never);
    return tools;
  };

  it("makes new routers and computers simulated, and switches unmanaged", async () => {
    await addNodes([
      { name: "R1", kind: "router" },
      { name: "PC1", kind: "computer" },
      { name: "SW1", kind: "switch" },
      { name: "R2", kind: "router", vendor: "cisco_ios" },
      { name: "R3", kind: "router", simulated: false },
      { name: "R4", kind: "router", vendor: "juniper_junos" },
    ]);
    expect(netopsOf("R1")).toMatchObject({ vendor: "vyos", simulated: true });
    expect(netopsOf("PC1")).toMatchObject({ vendor: "vpcs", simulated: true });
    expect(netopsOf("SW1")).toBeUndefined();
    expect(netopsOf("R2")).toMatchObject({ vendor: "cisco_ios", simulated: true });
    expect(netopsOf("R4")?.simulated).toBeUndefined();
    expect(netopsOf("R3")).toMatchObject({ vendor: "vyos" });
    expect(netopsOf("R3")?.simulated).toBeUndefined();
  });

  it("refuses to simulate an OS the Simulator can't stand in for", async () => {
    const tools = await addNodes([{ name: "R2", kind: "router", vendor: "juniper_junos" }]);
    const update = tools.find((t) => t.name === "update_node")!;
    await expect(update.execute("t", { name: "R2", patch: { simulated: true } } as never)).rejects.toThrow(
      /only VyOS, Cisco IOS and GNS3 VPCS can be simulated \(this is Juniper Junos\)/,
    );
    await update.execute("t", { name: "R2", patch: { vendor: "vyos", simulated: true } } as never);
    expect(netopsOf("R2")).toMatchObject({ vendor: "vyos", simulated: true });
  });

  it("stops simulating a Device whose OS changes to one that can't be", async () => {
    const tools = await addNodes([{ name: "R1", kind: "router" }]);
    await tools.find((t) => t.name === "update_node")!.execute("t", { name: "R1", patch: { vendor: "juniper_junos" } } as never);
    expect(netopsOf("R1")?.simulated).toBeUndefined();
  });
});

describe("names and links the agent asks for", () => {
  const s = useTopology.getState;
  async function setup() {
    s().newProject();
    const { tools } = toolsWith(async () => "approve");
    const call = async (name: string, args: object) => {
      const result = await tools.find((t) => t.name === name)!.execute("t", args as never);
      return (result.content[0] as { text: string }).text;
    };
    await call("add_nodes", { nodes: [{ name: "R1", kind: "router" }, { name: "R2", kind: "router" }] });
    return call;
  }

  it("refuses names that differ only in case, in one request or against the canvas", async () => {
    const call = await setup();
    const nodes = [{ name: "sw1", kind: "switch" }, { name: "SW1", kind: "switch" }];
    await expect(call("add_nodes", { nodes })).rejects.toThrow(/duplicate node name in request: SW1/);
    await expect(call("generate_topology", { nodes, links: [] })).rejects.toThrow(/duplicate node name/);
    await expect(call("add_nodes", { nodes: [{ name: "r1", kind: "router" }] })).rejects.toThrow(/already exists: r1/);
    expect(s().nodes).toHaveLength(2);
  });

  it("renames and changes the OS as one undo step", async () => {
    const call = await setup();
    const before = s().past.length;
    const text = await call("update_node", { name: "R1", patch: { new_name: "core", vendor: "cisco_ios" } });
    expect(text).toBe("Updated R1: name → core, vendor");
    expect(s().past.length).toBe(before + 1);
    s().undo();
    expect(s().nodes[0]).toMatchObject({ name: "R1", netops: { vendor: "vyos" } });
  });

  it("changes nothing when the new name is refused", async () => {
    const call = await setup();
    const { nodes, past } = s();
    const patch = { new_name: "r2", vendor: "cisco_ios" };
    await expect(call("update_node", { name: "R1", patch })).rejects.toThrow("a node named R2 already exists");
    await expect(call("update_node", { name: "R1", patch: { new_name: " " } })).rejects.toThrow(/can't be empty/);
    expect(s().nodes).toBe(nodes);
    expect(s().past).toBe(past);
    expect(await call("update_node", { name: "R1", patch: { new_name: "R1" } })).toBe("No changes.");
  });

  it("adds the links it can and explains the rest", async () => {
    const call = await setup();
    s().addShape("text", 0, 0);
    const links = [
      { source: "r1", target: "R2" },
      { source: "R1", target: "R9" },
      { source: "R1", target: "R1" },
      { source: "R1", target: "Text" },
    ];
    const text = await call("add_links", { links });
    expect(text).toContain("Added 1 link(s).");
    expect(text).toContain("unknown target node: R9");
    expect(text).toContain("self-loop not allowed on R1");
    expect(text).toContain("R1<->Text: Text is a drawing");
  });

  it("says when a requested port was in use and another was taken", async () => {
    const call = await setup();
    const link = { source: "R1", target: "R2", source_interface: "eth1" };
    expect(await call("add_links", { links: [link] })).toBe("Added 1 link(s).");
    expect(await call("add_links", { links: [link] })).toBe(
      "Added 1 link(s).\nChanged ports:\n- R1 eth1 is already in use: used eth0 instead",
    );
  });
});

describe("arrange_nodes", () => {
  it("reshapes listed nodes and leaves the rest alone", async () => {
    useTopology.getState().newProject();
    const { tools } = toolsWith(async () => "approve");
    await tools.find((t) => t.name === "generate_topology")!.execute("t", {
      nodes: [
        { name: "a", kind: "router" },
        { name: "b", kind: "router" },
        { name: "c", kind: "router" },
        { name: "pc", kind: "computer" },
      ],
      links: [{ source: "a", target: "b" }, { source: "b", target: "c" }, { source: "c", target: "pc" }],
    } as never);
    const pcBefore = centreOf("pc");

    await tools.find((t) => t.name === "arrange_nodes")!.execute("t", {
      positions: [
        { name: "a", x: 50, y: 0 },
        { name: "b", x: 0, y: 100 },
        { name: "c", x: 100, y: 100 },
      ],
    } as never);

    const a = centreOf("a"), b = centreOf("b"), c = centreOf("c");
    expect(a.y).toBeLessThan(b.y - 100);
    expect(Math.abs(b.y - c.y)).toBeLessThan(5);
    expect(a.x).toBeGreaterThan(b.x);
    expect(a.x).toBeLessThan(c.x);
    expect(centreOf("pc")).toEqual(pcBefore);
  });

  it("changes nothing when rejected", async () => {
    useTopology.getState().newProject();
    const { tools } = toolsWith(async () => "approve");
    await tools.find((t) => t.name === "generate_topology")!.execute("t", {
      nodes: [{ name: "a", kind: "router" }, { name: "b", kind: "router" }],
      links: [],
    } as never);
    const before = useTopology.getState().nodes;
    const { tools: rejecting } = toolsWith(async () => "reject");
    const result = await rejecting.find((t) => t.name === "arrange_nodes")!.execute("t", {
      positions: [{ name: "a", x: 0, y: 100 }, { name: "b", x: 0, y: 0 }],
    } as never);
    expect(isRejected(result.details)).toBe(true);
    expect(useTopology.getState().nodes).toBe(before);
  });
});

describe("layout tools after a slow approval", () => {
  async function seed() {
    useTopology.getState().newProject();
    const { tools } = toolsWith(async () => "approve");
    await tools.find((t) => t.name === "generate_topology")!.execute("t", {
      nodes: [
        { name: "a", kind: "router" },
        { name: "b", kind: "router" },
        { name: "c", kind: "router" },
      ],
      links: [{ source: "a", target: "b" }],
    } as never);
  }
  const byName = (name: string) => useTopology.getState().nodes.find((n) => n.name === name);

  it("relayout keeps edits the user made while the bubble was open", async () => {
    await seed();
    const { tools } = toolsWith(async () => {
      // While the approval is pending: rename a, delete c, add d.
      const s = useTopology.getState();
      s.updateNode(byName("a")!.id, { name: "a-renamed" });
      s.removeNodesAndLinks([byName("c")!.id], []);
      s.addNode({ id: "d", name: "d", kind: "router", node_type: "router", x: 0, y: 0 });
      return "approve";
    });
    await tools.find((t) => t.name === "relayout")!.execute("t", {} as never);
    const names = useTopology.getState().nodes.map((n) => n.name).sort();
    expect(names).toEqual(["a-renamed", "b", "d"]);
  });

  it("arrange_nodes doesn't resurrect deleted nodes or revert renames", async () => {
    await seed();
    const { tools } = toolsWith(async () => {
      const s = useTopology.getState();
      s.removeNodesAndLinks([byName("c")!.id], []);
      s.updateNode(byName("b")!.id, { name: "b2" });
      return "approve";
    });
    const result = await tools.find((t) => t.name === "arrange_nodes")!.execute("t", {
      positions: [
        { name: "a", x: 0, y: 0 },
        { name: "c", x: 100, y: 0 },
      ],
    } as never);
    const names = useTopology.getState().nodes.map((n) => n.name).sort();
    expect(names).toEqual(["a", "b2"]);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toMatch(/Unknown node\(s\): c/);
  });

  it("arrange_nodes reports when every listed node is gone after approval", async () => {
    await seed();
    const { tools } = toolsWith(async () => {
      useTopology.getState().removeNodesAndLinks([byName("a")!.id], []);
      return "approve";
    });
    const result = await tools.find((t) => t.name === "arrange_nodes")!.execute("t", {
      positions: [{ name: "a", x: 0, y: 0 }],
    } as never);
    expect((result.content[0] as { text: string }).text).toMatch(/Nothing arranged/);
    expect(useTopology.getState().nodes.map((n) => n.name).sort()).toEqual(["b", "c"]);
  });
});

// ---- argument validation (pi-ai 1.5+ validates with pi-schema, not TypeBox) ----

describe("tool arguments as the agent loop validates them", () => {
  const { tools } = toolsWith(async () => "approve");
  const validate = (name: string, args: Record<string, unknown>) =>
    validateToolArguments(tools.find((t) => t.name === name)!, {
      type: "toolCall",
      id: "c1",
      name,
      arguments: args as never,
    });

  it("accepts well-formed calls unchanged", () => {
    const cases: [string, Record<string, unknown>][] = [
      ["run_commands", configBatch],
      ["list_devices", {}],
      ["check_state", { refresh: true }],
      [
        "generate_topology",
        {
          nodes: [
            { name: "r1", kind: "router", position: { x: 10, y: 20 } },
            { name: "r2", kind: "router" },
          ],
          links: [{ source: "r1", target: "r2" }],
          layout: "LR",
        },
      ],
      ["add_links", { links: [{ source: "r1", target: "r2", source_interface: "eth0" }] }],
      ["update_node", { name: "r1", patch: { new_name: "core1" } }],
      ["relayout", { direction: "TB" }],
      [
        "arrange_nodes",
        {
          positions: [
            { name: "r1", x: 0, y: 0 },
            { name: "r2", x: 100, y: 0 },
          ],
        },
      ],
    ];
    for (const [name, args] of cases) expect(validate(name, args), name).toEqual(args);
  });

  it("coerces the loose types models send", () => {
    expect(validate("check_state", { refresh: "true" })).toEqual({ refresh: true });
    expect(
      validate("arrange_nodes", {
        positions: [
          { name: "r1", x: "0", y: "5" },
          { name: "r2", x: 100, y: "0" },
        ],
      }),
    ).toEqual({
      positions: [
        { name: "r1", x: 0, y: 5 },
        { name: "r2", x: 100, y: 0 },
      ],
    });
  });

  it("rejects calls that break the schema", () => {
    expect(() => validate("run_commands", { batches: [] })).toThrow();
    expect(() => validate("run_commands", { batches: [{ device: "sim1", mode: "write", commands: ["x"] }] })).toThrow();
    expect(() => validate("generate_topology", { nodes: [{ name: "r1", kind: "toaster" }], links: [] })).toThrow();
  });
});
