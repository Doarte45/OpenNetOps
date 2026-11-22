import { describe, expect, it } from "vitest";
import { NodeChangeset, type NodeChange } from "@xyflow/react";
import { applyDimensionChanges } from "./measuredNodes";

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
      { id: "a", type: "dimensions", dimensions: { width: 200, height: 80 }, resizing: true },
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
});
