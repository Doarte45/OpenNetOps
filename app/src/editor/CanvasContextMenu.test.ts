import { describe, expect, it } from "vitest";
import { gns3PowerItems } from "./CanvasContextMenu";

describe("gns3PowerItems", () => {
  it("labels each action with how many nodes it applies to and hides empty ones", () => {
    expect(gns3PowerItems({ start: ["a", "b"], running: [] }).map((i) => i.label)).toEqual(["Start 2 devices"]);
    expect(gns3PowerItems({ start: [], running: ["c"] }).map((i) => i.label)).toEqual(["Stop 1 device", "Reload 1 device"]);
    expect(gns3PowerItems({ start: [], running: [] })).toEqual([]);
  });
});
