import { describe, expect, it } from "vitest";
import { nextPreference } from "./theme";

describe("theme", () => {
  it("cycles system → light → dark → system", () => {
    expect(nextPreference("system")).toBe("light");
    expect(nextPreference("light")).toBe("dark");
    expect(nextPreference("dark")).toBe("system");
  });
});
