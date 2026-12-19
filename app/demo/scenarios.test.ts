import { describe, expect, it } from "vitest";
import recorded from "./devices.json";
import { SUGGESTIONS } from "../src/agent/suggestions";
import { FIX, PROMPT_LINK, reply, SCENARIOS, scenarioFor, scriptedRuns } from "./scenarios";
import type { Recording } from "./fakeSidecar";
import { VYOS_COMMAND_LIST } from "../src/stateCheck/vyos";

const recordings = recorded as Recording[];

describe("demo scenarios", () => {
  it("script every suggestion an empty Thread offers, in its order", () => {
    expect(SCENARIOS.map((s) => s.prompt)).toEqual(SUGGESTIONS);
  });

  // Each scripted command is answered from devices.json, matched on its exact
  // batches and on whether the fix has run. If a Scenario changes, re-record
  // (site/scripts/record-demo-devices.mjs), or the demo answers "not part of
  // the demo" instead of device output.
  it.each(SCENARIOS.map((s) => [s.prompt, s] as const))("has a recording for every command of %s", (_, scenario) => {
    let fixed = false;
    for (const batches of scriptedRuns(scenario)) {
      const key = JSON.stringify({ batches });
      const hit = recordings.find((r) => r.fixed === fixed && JSON.stringify(r.request) === key);
      expect(hit, `${key} (fixed: ${fixed})`).toBeDefined();
      if (batches.some((b) => b.mode === "config")) fixed = true;
    }
  });

  it("has the State panel's check, before and after the fix", () => {
    const checks = recordings.filter((r) =>
      (r.request as { batches: Array<{ commands: string[] }> }).batches.every(
        (b) => JSON.stringify(b.commands) === JSON.stringify(VYOS_COMMAND_LIST),
      ),
    );
    expect(checks.map((r) => r.fixed).sort()).toEqual([false, true]);
  });

  it("recorded only successful batches", () => {
    const text = recordings.map((r) => (typeof r.response === "string" ? r.response : JSON.stringify(r.response))).join("\n");
    expect(text).not.toMatch(/"ok": ?false/);
  });

  it("finds the Scenario in the visitor's own wording", () => {
    expect(scenarioFor("can pc1 ping PC4?")).toBe(FIX);
    expect(scenarioFor("list my devices")?.prompt).toBe("What devices do I have?");
    expect(scenarioFor("routes on HQ")?.prompt).toBe("Show the routing table on every router");
    expect(scenarioFor("is every site reachable")?.prompt).toBe("Check reachability between all sites");
    expect(scenarioFor("hello")).toBeUndefined();
  });
});

describe("demo replies", () => {
  const tools = [{}];
  const ask = (text: string, assistants = 0) => ({
    tools,
    messages: [{ role: "user", content: text }, ...Array.from({ length: assistants }, () => ({ role: "assistant", content: "" }))],
  });

  it("plays the Scenario turn by turn", () => {
    expect(reply(ask(FIX.prompt), false)).toBe(FIX.turns[0]);
    expect(reply(ask(FIX.prompt, 2), false)).toBe(FIX.turns[2]);
  });

  it("answers anything off-script with the prompts as links", () => {
    const { text } = reply(ask("write me a poem"), false);
    for (const s of SCENARIOS) expect(text).toContain(`(${PROMPT_LINK}${encodeURIComponent(s.prompt)})`);
  });

  it("points to Reset demo once the fix has run, unless only the Topology is read", () => {
    expect(reply(ask(SCENARIOS[0].prompt), true)).toBe(SCENARIOS[0].turns[0]);
    expect(reply(ask(SCENARIOS[1].prompt), true).text).toMatch(/Reset demo/);
    expect(reply(ask(FIX.prompt), true).text).toMatch(/^That's fixed/);
  });

  it("titles the Thread after the suggestion that started it", () => {
    expect(reply({ messages: [{ role: "user", content: `Title this: ${FIX.prompt}` }] }, false).text).toBe(FIX.title);
  });
});
