import { describe, expect, it, vi } from "vitest";
import type { SidecarClient, SimLineResult } from "../lib/sidecar";
import { SimSession } from "./simSession";

/** A fake Simulator: echoes the line back as output, commits on "commit";
 *  `?` is its help key, answered with "help:<line>". */
function fakeSidecar() {
  const calls: string[] = [];
  const simLine = vi.fn(async (_device: string, line: string, _state: unknown, help = false): Promise<SimLineResult> => {
    calls.push(help ? `${line}?` : line);
    return {
      output: help ? `help:${line}` : line ? `out:${line}` : "",
      prompt: "R1> ",
      state: {},
      config: line === "commit" ? ["set system host-name R1"] : null,
      closed: line === "exit",
      help_key: true,
    };
  });
  return { sidecar: { simLine } as unknown as SidecarClient, calls };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("SimSession", () => {
  it("opens with the prompt, answers lines in order and records the screen", async () => {
    const { sidecar, calls } = fakeSidecar();
    const saveConfig = vi.fn();
    const s = new SimSession({ sidecar, device: "R1", saveConfig });
    let screen = "";
    s.start({ write: (t) => (screen += t), ended: () => {} });
    s.input("show a\rcommit\r"); // typed before the session even opened
    for (let i = 0; i < 5; i++) await flush();
    expect(calls).toEqual(["", "show a", "commit"]);
    expect(saveConfig).toHaveBeenCalledWith("R1", ["set system host-name R1"]);
    expect(screen).toContain("out:show a");
    const end = s.dispose();
    expect(end.changed).toBe(true);
    expect(end.transcript).toContain("R1> show a\nout:show a\nR1> commit\nout:commit\nR1> ");
  });

  it("ends when the device closes the session", async () => {
    const { sidecar } = fakeSidecar();
    const ended = vi.fn();
    const s = new SimSession({ sidecar, device: "R1", saveConfig: () => {} });
    s.start({ write: () => {}, ended });
    await flush();
    s.input("exit\r");
    for (let i = 0; i < 3; i++) await flush();
    expect(ended).toHaveBeenCalled();
  });

  it("answers the help key and gives the line back to finish", async () => {
    const { sidecar, calls } = fakeSidecar();
    const s = new SimSession({ sidecar, device: "R1", saveConfig: () => {} });
    let screen = "";
    s.start({ write: (t) => (screen += t), ended: () => {} });
    await flush();
    s.input("show ?");
    for (let i = 0; i < 3; i++) await flush();
    s.input("version\r");
    for (let i = 0; i < 3; i++) await flush();
    expect(calls).toEqual(["", "show ?", "show version"]);
    expect(screen).toContain("show \r\nhelp:show \r\nR1> show \x1b[5D"); // the line, given back
    expect(s.dispose().transcript).toContain("R1> show \nhelp:show \nR1> show version\nout:show version\nR1> ");
  });

  it("replays the screen to a remounted view", async () => {
    const { sidecar, calls } = fakeSidecar();
    const s = new SimSession({ sidecar, device: "R1", saveConfig: () => {} });
    s.start({ write: () => {}, ended: () => {} });
    await flush();
    let again = "";
    s.start({ write: (t) => (again += t), ended: () => {} });
    expect(again).toBe("R1> ");
    expect(calls).toEqual([""]);
  });
});
