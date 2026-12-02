import { describe, expect, it } from "vitest";
import { PLACEABLE_SYMBOLS, symbolByKind } from "./symbols";

describe("load-only kinds", () => {
  it("can't place a new hub, but still draws a saved or imported one", () => {
    expect(PLACEABLE_SYMBOLS.map((s) => s.kind)).not.toContain("hub");
    expect(symbolByKind("hub")?.label).toBe("Hub");
  });
});
