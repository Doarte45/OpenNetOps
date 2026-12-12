import { describe, expect, it } from "vitest";
import { layoutNodes, layoutWithHints } from "./autoLayout";
import type { OnopsLink, OnopsNode } from "./topologyStore";
import { DEVICE_BOX } from "../lib/kinds";

function dev(id: string, kind = "router", x = 0, y = 0): OnopsNode {
  return { id, name: id, kind, node_type: "router", x, y };
}
function link(source: string, target: string): OnopsLink {
  return { id: `${source}-${target}`, source, target };
}

// A small campus: core routers, a firewall, two access switches and hosts.
const NODES: OnopsNode[] = [
  dev("r1"), dev("r2"), dev("r3"), dev("fw", "firewall"),
  dev("sw1", "switch"), dev("sw2", "switch"),
  dev("pc1", "computer"), dev("pc2", "computer"), dev("pc3", "computer"), dev("srv", "computer"),
];
const LINKS: OnopsLink[] = [
  link("r1", "r2"), link("r2", "r3"), link("r1", "r3"), link("r1", "fw"),
  link("fw", "sw1"), link("r2", "sw2"), link("sw1", "pc1"), link("sw1", "pc2"),
  link("sw2", "pc3"), link("sw2", "srv"), link("r3", "srv"),
];

const pos = (nodes: OnopsNode[]) => Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y]]));

function overlaps(nodes: OnopsNode[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < nodes.length; i++)
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      if (Math.abs(a.x - b.x) < DEVICE_BOX && Math.abs(a.y - b.y) < DEVICE_BOX) out.push(`${a.id}/${b.id}`);
    }
  return out;
}

describe("layoutNodes", () => {
  it.each(["LR", "TB"] as const)("places every device without overlap (%s)", (direction) => {
    const out = layoutNodes(NODES, LINKS, { direction });
    expect(out).toHaveLength(NODES.length);
    expect(overlaps(out)).toEqual([]);
  });

  it("flows along links in the layout direction", () => {
    const lr = Object.fromEntries(layoutNodes(NODES, LINKS, { direction: "LR" }).map((n) => [n.id, n]));
    expect(lr.r1.x).toBeLessThan(lr.fw.x);
    expect(lr.fw.x).toBeLessThan(lr.sw1.x);
    expect(lr.sw1.x).toBeLessThan(lr.pc1.x);
    const tb = Object.fromEntries(layoutNodes(NODES, LINKS, { direction: "TB" }).map((n) => [n.id, n]));
    expect(tb.r1.y).toBeLessThan(tb.fw.y);
    expect(tb.sw2.y).toBeLessThan(tb.pc3.y);
  });

  it("anchors the bounding box top-left", () => {
    const out = layoutNodes(NODES, LINKS, { anchor: { x: 100, y: 50 } });
    expect(Math.min(...out.map((n) => n.x))).toBe(100);
    expect(Math.min(...out.map((n) => n.y))).toBe(50);
  });

  it("leaves annotation shapes where they are", () => {
    const shape: OnopsNode = { ...dev("note", "text", 7, 9), shape: { kind: "text", width: 120, height: 40 } };
    const out = layoutNodes([...NODES, shape], LINKS);
    expect(out.find((n) => n.id === "note")).toMatchObject({ x: 7, y: 9 });
  });

  // Locks the exact layout so a dagre upgrade that moves devices is noticed.
  // If a deliberate change moves them, check the canvas, then update with -u.
  it.each(["LR", "TB"] as const)("produces a stable layout (%s)", (direction) => {
    expect(pos(layoutNodes(NODES, LINKS, { direction }))).toMatchSnapshot();
  });
});

describe("layoutWithHints", () => {
  it("keeps hinted devices in their hinted arrangement and places the rest clear of them", () => {
    const hints = new Map([
      ["r1", { x: 0, y: 0 }],
      ["r2", { x: 1, y: 0 }],
    ]);
    const out = layoutWithHints(NODES, LINKS, hints);
    const byId = Object.fromEntries(out.map((n) => [n.id, n]));
    expect(byId.r1.x).toBeLessThan(byId.r2.x);
    expect(byId.r1.y).toBe(byId.r2.y);
    expect(overlaps(out)).toEqual([]);
  });
});
