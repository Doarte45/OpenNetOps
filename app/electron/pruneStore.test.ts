import { describe, expect, it } from "vitest";
import { pruneByTopologyPath } from "./pruneStore";

interface Rec {
  id: string;
  topologyPath: string | null;
  ts: number;
}

function rec(id: string, topologyPath: string | null, ts: number): Rec {
  return { id, topologyPath, ts };
}

function prune(items: Rec[], cap: number) {
  return pruneByTopologyPath(
    items,
    (r) => r.topologyPath,
    (r) => r.ts,
    cap,
  );
}

function ids(items: Rec[]): string[] {
  return items.map((r) => r.id);
}

describe("pruneByTopologyPath", () => {
  it("is a no-op under the cap, returning the same array reference", () => {
    const items = [rec("a", "p1", 1), rec("b", "p1", 2)];
    const result = prune(items, 2);
    expect(result.changed).toBe(false);
    expect(result.items).toBe(items);
  });

  it("evicts the oldest by timestamp when over the cap", () => {
    const items = [rec("old", "p1", 1), rec("mid", "p1", 2), rec("new", "p1", 3)];
    const result = prune(items, 2);
    expect(result.changed).toBe(true);
    expect(ids(result.items)).toEqual(["mid", "new"]);
  });

  it("caps each topologyPath group independently", () => {
    const items = [
      rec("a1", "p1", 1),
      rec("b1", "p2", 1),
      rec("a2", "p1", 2),
      rec("b2", "p2", 2),
      rec("a3", "p1", 3),
    ];
    const result = prune(items, 2);
    // p1 loses its oldest (a1); p2 is at cap and untouched.
    expect(ids(result.items)).toEqual(["b1", "a2", "b2", "a3"]);
  });

  it("caps the null-path group too", () => {
    const items = [rec("n1", null, 1), rec("n2", null, 2), rec("n3", null, 3)];
    const result = prune(items, 2);
    expect(ids(result.items)).toEqual(["n2", "n3"]);
  });

  it("preserves the original array order of survivors", () => {
    // Stored order deliberately not timestamp order.
    const items = [
      rec("c", "p1", 3),
      rec("a", "p1", 1),
      rec("d", "p1", 4),
      rec("b", "p1", 2),
    ];
    const result = prune(items, 2);
    expect(ids(result.items)).toEqual(["c", "d"]);
  });

  it("tie-breaks equal timestamps by keeping later array positions", () => {
    const items = [rec("first", "p1", 5), rec("second", "p1", 5), rec("third", "p1", 5)];
    const result = prune(items, 2);
    expect(ids(result.items)).toEqual(["second", "third"]);
  });
});
