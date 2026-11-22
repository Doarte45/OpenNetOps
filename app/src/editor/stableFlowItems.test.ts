import { describe, expect, it } from "vitest";
import { reuseStable, sameFlowItem } from "./stableFlowItems";

const shape = { kind: "rect", width: 10, height: 10 };
const node = (id: string, x: number, extra: object = {}) => ({
  id,
  type: "device",
  position: { x, y: 0 },
  measured: { width: 76, height: 100 },
  data: { name: id, status: "ready" },
  selected: false,
  ...extra,
});

describe("sameFlowItem", () => {
  it("compares data, position and measured one level deep", () => {
    expect(sameFlowItem(node("a", 1), node("a", 1))).toBe(true);
    expect(sameFlowItem(node("a", 1), node("a", 2))).toBe(false);
    expect(sameFlowItem(node("a", 1), node("a", 1, { selected: true }))).toBe(false);
    expect(sameFlowItem(node("a", 1), node("a", 1, { data: { name: "a", status: "warn" } }))).toBe(false);
    expect(sameFlowItem(node("a", 1), node("a", 1, { measured: undefined }))).toBe(false);
  });

  it("compares nested objects inside data by reference", () => {
    expect(sameFlowItem(node("a", 1, { data: { shape } }), node("a", 1, { data: { shape } }))).toBe(true);
    expect(
      sameFlowItem(node("a", 1, { data: { shape } }), node("a", 1, { data: { shape: { ...shape } } })),
    ).toBe(false);
  });

  it("notices added or removed fields", () => {
    expect(sameFlowItem(node("a", 1), node("a", 1, { zIndex: -1 }))).toBe(false);
    expect(sameFlowItem({ id: "a", x: undefined }, { id: "a", y: undefined })).toBe(false);
  });
});

describe("reuseStable", () => {
  it("keeps unchanged objects and swaps in changed ones", () => {
    const prev = [node("a", 1), node("b", 1), node("c", 1)];
    const next = [node("a", 1), node("b", 5), node("c", 1)];
    const out = reuseStable(prev, next);
    expect(out[0]).toBe(prev[0]);
    expect(out[1]).toBe(next[1]);
    expect(out[2]).toBe(prev[2]);
  });

  it("returns the previous array when nothing changed", () => {
    const prev = [node("a", 1), node("b", 1)];
    expect(reuseStable(prev, [node("a", 1), node("b", 1)])).toBe(prev);
  });

  it("returns a new array when items are added, removed or reordered", () => {
    const prev = [node("a", 1), node("b", 1)];
    const added = reuseStable(prev, [node("a", 1), node("b", 1), node("c", 1)]);
    expect(added).not.toBe(prev);
    expect(added[0]).toBe(prev[0]);
    expect(reuseStable(prev, [node("a", 1)])).toEqual([prev[0]]);
    const reordered = reuseStable(prev, [node("b", 1), node("a", 1)]);
    expect(reordered).not.toBe(prev);
    expect(reordered).toEqual([prev[1], prev[0]]);
  });
});
