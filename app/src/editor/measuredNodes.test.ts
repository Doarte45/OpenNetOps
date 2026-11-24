import { describe, expect, it } from "vitest";
import { NodeChangeset, type NodeChange } from "@xyflow/react";
import { applyDimensionChanges, pruneMeasured } from "./measuredNodes";

describe("applyDimensionChanges", () => {
  it("records measured sizes from dimension changes", () => {
    const changes: NodeChange[] = [
      { id: "a", type: "dimensions", dimensions: { width: 76, height: 100 } },
      { id: "b", type: "dimensions", dimensions: { width: 120, height: 40 } },
    ];
    expect(applyDimensionChanges({}, changes)).toEqual({
      a: { width: 76, height: 100 },
      b: { width: 120, height: 40 },
    });
  });

  it("returns the same object when nothing changed", () => {
    const prev = { a: { width: 76, height: 100 } };
    expect(
      applyDimensionChanges(prev, [
        { id: "a", type: "dimensions", dimensions: { width: 76, height: 100 } },
        { id: "a", type: "position", position: { x: 1, y: 2 } },
        { id: "a", type: "select", selected: true },
      ]),
    ).toBe(prev);
  });

  it("ignores dimension changes without dimensions", () => {
    const prev = {};
    expect(applyDimensionChanges(prev, [{ id: "a", type: "dimensions" }])).toBe(prev);
  });

  it("updates a resized node without mutating the previous map", () => {
    const prev = { a: { width: 76, height: 100 } };
    const next = applyDimensionChanges(prev, [
      { id: "a", type: "dimensions", dimensions: { width: 200, height: 80 } },
    ]);
    expect(next).toEqual({ a: { width: 200, height: 80 } });
    expect(prev).toEqual({ a: { width: 76, height: 100 } });
  });

  it("forgets removed nodes", () => {
    const prev = { a: { width: 1, height: 1 }, b: { width: 2, height: 2 } };
    expect(applyDimensionChanges(prev, [{ id: "a", type: "remove" }])).toEqual({
      b: { width: 2, height: 2 },
    });
  });

  it("reads the changeset React Flow 13 passes to onNodesChange", () => {
    const changes = new NodeChangeset([
      { id: "a", type: "position", position: { x: 0, y: 0 }, dragging: true },
      { id: "a", type: "dimensions", dimensions: { width: 76, height: 100 } },
    ]);
    expect(applyDimensionChanges({}, changes)).toEqual({ a: { width: 76, height: 100 } });
  });

  it("ignores NodeResizer's pointer-based estimates", () => {
    const prev = { a: { width: 120, height: 30 } };
    expect(
      applyDimensionChanges(prev, [
        { id: "a", type: "dimensions", resizing: true, dimensions: { width: 20, height: 30 } },
        { id: "a", type: "dimensions", resizing: false, dimensions: { width: 20, height: 30 } },
      ]),
    ).toBe(prev);
  });
});

describe("pruneMeasured", () => {
  it("drops sizes of nodes no longer on the canvas", () => {
    const prev = { a: { width: 1, height: 1 }, "__shape-preview": { width: 300, height: 200 } };
    expect(pruneMeasured(prev, ["a"])).toEqual({ a: { width: 1, height: 1 } });
  });

  it("returns the same object when every node is still there", () => {
    const prev = { a: { width: 1, height: 1 } };
    expect(pruneMeasured(prev, ["a", "b"])).toBe(prev);
  });
});
