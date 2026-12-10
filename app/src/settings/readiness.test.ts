import { describe, expect, it } from "vitest";
import { noneReady, type Readiness } from "./readiness";

const all = (v: boolean | null): Readiness => ({ claude: v, codex: v, antigravity: v, pi: v });

describe("noneReady", () => {
  it("is true only when every harness is known not to be ready", () => {
    expect(noneReady(all(false))).toBe(true);
    expect(noneReady({ ...all(false), pi: true })).toBe(false);
  });

  it("waits while any harness is still unknown", () => {
    expect(noneReady({ ...all(false), codex: null })).toBe(false);
    expect(noneReady(all(null))).toBe(false);
  });
});
