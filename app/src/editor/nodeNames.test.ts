import { describe, expect, it } from "vitest";
import { uniqueNodeName } from "./nodeNames";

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
