import { describe, expect, it } from "vitest";
import { planFocus, unionBox } from "./focusPlan";

const screen = { width: 1000, height: 800 };

describe("planFocus", () => {
  it("leaves the viewport alone when the target is already visible", () => {
    expect(planFocus({ x: 100, y: 100, width: 56, height: 78 }, { x: 0, y: 0, zoom: 1 }, screen)).toEqual({
      kind: "none",
    });
  });

  it("pans at the current zoom when the target is off-screen", () => {
    expect(planFocus({ x: 2000, y: 100, width: 50, height: 50 }, { x: 0, y: 0, zoom: 1 }, screen)).toEqual({
      kind: "pan",
      x: 2025,
      y: 125,
    });
  });

  it("pans when the target is only clipped by the margin", () => {
    expect(planFocus({ x: 970, y: 100, width: 20, height: 20 }, { x: 0, y: 0, zoom: 1 }, screen).kind).toBe("pan");
  });

  it("accounts for viewport offset and zoom", () => {
    // At zoom 2 with the viewport shifted left by 1000, x=600 sits at screen 200.
    expect(planFocus({ x: 600, y: 100, width: 50, height: 50 }, { x: -1000, y: 0, zoom: 2 }, screen).kind).toBe(
      "none",
    );
  });

  it("falls back to a fit when the target is wider than the screen at this zoom", () => {
    expect(planFocus({ x: 0, y: 0, width: 3000, height: 50 }, { x: 0, y: 0, zoom: 1 }, screen)).toEqual({
      kind: "fit",
    });
  });
});

describe("unionBox", () => {
  it("bounds every box", () => {
    expect(
      unionBox([
        { x: 0, y: 10, width: 10, height: 10 },
        { x: 50, y: 0, width: 10, height: 5 },
      ]),
    ).toEqual({ x: 0, y: 0, width: 60, height: 20 });
  });

  it("is null for nothing", () => {
    expect(unionBox([])).toBeNull();
  });
});
