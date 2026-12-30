import { describe, expect, it } from "vitest";
import { copyNodeName, findNodeByName, firstDuplicateName, uniqueNodeName } from "./nodeNames";

describe("uniqueNodeName", () => {
  it("uses the start number when it is free", () => {
    expect(uniqueNodeName("Router", 1, [])).toBe("Router1");
  });

  it("skips names already taken, case-insensitively", () => {
    // Two routers exist, but one was renamed so the count-based name clashes.
    const nodes = [{ name: "router3" }, { name: "Router4" }];
    expect(uniqueNodeName("Router", 3, nodes)).toBe("Router5");
  });
});

describe("names ignore case", () => {
  it("prefers an exact match when finding a node", () => {
    const nodes = [{ name: "r1" }, { name: "R1" }];
    expect(findNodeByName(nodes, "R1")).toBe(nodes[1]);
    expect(findNodeByName([nodes[0]], "R1")).toBe(nodes[0]);
    expect(findNodeByName(nodes, "R2")).toBeUndefined();
  });

  it("finds a repeated name", () => {
    expect(firstDuplicateName(["R1", "R2", "r1"])).toBe("r1");
    expect(firstDuplicateName(["R1", "R2"])).toBeUndefined();
  });

  it("numbers a copy past the names in use", () => {
    expect(copyNodeName("core", [])).toBe("core");
    expect(copyNodeName("core", [{ name: "CORE" }])).toBe("core2");
    expect(copyNodeName("Router3", [{ name: "router3" }, { name: "ROUTER4" }])).toBe("Router5");
  });
});
