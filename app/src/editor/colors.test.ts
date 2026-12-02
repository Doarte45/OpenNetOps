import { describe, expect, it } from "vitest";
import { isThemeTextColor, normalizeColor, themedTextColor } from "./colors";

describe("text colors", () => {
  it("follows the theme when unset or the legacy default", () => {
    expect(isThemeTextColor(undefined)).toBe(true);
    expect(isThemeTextColor("#E6E6E6")).toBe(true);
    expect(themedTextColor(undefined)).toBe("var(--text)");
    expect(themedTextColor("#e6e6e6")).toBe("var(--text)");
  });

  it("keeps a color the user picked", () => {
    expect(isThemeTextColor("#ff0000")).toBe(false);
    expect(themedTextColor("#ff0000")).toBe("#ff0000");
  });

  it("normalizes colors for <input type=color>", () => {
    expect(normalizeColor("#abc")).toBe("#aabbcc");
    expect(normalizeColor("#123456")).toBe("#123456");
    expect(normalizeColor("rgba(1,2,3,0.5)")).toBe("#1f6feb");
  });
});
