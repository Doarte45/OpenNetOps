import { describe, expect, it } from "vitest";
import { LIGHT_COLORS, PLACEABLE_SYMBOLS, symbolByKind } from "./symbols";

describe("load-only kinds", () => {
  it("can't place a new hub, but still draws a saved or imported one", () => {
    expect(PLACEABLE_SYMBOLS.map((s) => s.kind)).not.toContain("hub");
    expect(symbolByKind("hub")?.label).toBe("Hub");
  });

  it("can't place a new NAT, but still draws one from a GNS3 project", () => {
    expect(PLACEABLE_SYMBOLS.map((s) => s.kind)).not.toContain("nat");
    expect(symbolByKind("nat")?.label).toBe("NAT");
  });
});

describe("light icons", () => {
  const files = import.meta.glob("../assets/symbols/*.svg", { query: "?raw", import: "default", eager: true });

  it("has a light color for every color an icon uses", () => {
    for (const [path, svg] of Object.entries(files)) {
      for (const color of (svg as string).match(/#[0-9a-f]{6}/gi) ?? []) {
        expect(LIGHT_COLORS, `${path} uses ${color}`).toHaveProperty(color.toLowerCase());
      }
    }
  });

  it("draws the light icon in the light colors", () => {
    const router = symbolByKind("router")!.symbol;
    expect(decodeURIComponent(router.dark)).toContain("#20212a");
    expect(decodeURIComponent(router.light)).not.toContain("#20212a");
    expect(decodeURIComponent(router.light)).toContain("#d2d4e2");
  });
});
