import { describe, expect, it } from "vitest";
import { AGENT_HARNESSES, CLI_HARNESSES, isAgentHarness, isCliHarness, SYNCED_FLAG } from "./harness";

describe("harness names", () => {
  it("knows every harness, pi included, and only those", () => {
    expect([...AGENT_HARNESSES]).toEqual(["claude", "codex", "antigravity", "pi"]);
    for (const h of AGENT_HARNESSES) expect(isAgentHarness(h)).toBe(true);
    for (const v of ["gemini", "", null, undefined, 1, {}]) expect(isAgentHarness(v)).toBe(false);
  });

  it("treats pi as the one harness without a CLI", () => {
    expect(CLI_HARNESSES.every(isCliHarness)).toBe(true);
    expect(isCliHarness("pi")).toBe(false);
    expect(isCliHarness(undefined)).toBe(false);
  });

  it("keeps the synced flag names saved Threads already use", () => {
    expect(SYNCED_FLAG).toEqual({ claude: "claudeSynced", codex: "codexSynced", antigravity: "agySynced" });
  });
});
