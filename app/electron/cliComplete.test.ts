import { describe, expect, it, vi } from "vitest";
import type { CliStatus } from "../src/types/api";
import { oneShot, taskPrompt } from "./cliComplete";
import type { CliLocator } from "./cliLocator";

function cli(status: CliStatus): CliLocator {
  return {
    status: async () => status,
    require: async () => "/bin/tool",
    writeConfiguredPath: async () => {},
    pathToStore: (p) => p,
  };
}
const ok = cli({ state: "ok", path: "/bin/tool", version: "1.0.0", tested: "1.0.0", source: "path", outdated: false });
const answer = { text: "Title", usage: { input: 3, output: 1, cost: 0 } };

describe("taskPrompt", () => {
  it("puts the task before the input", () => {
    expect(taskPrompt({ system: "Name it.", user: "hello" })).toBe("Name it.\n\n<input>\nhello\n</input>");
  });
});

describe("oneShot", () => {
  it("returns null without running when the CLI isn't installed", async () => {
    const run = vi.fn();
    const missing = cli({ state: "missing", searched: [] });
    expect(await oneShot({ tag: "t", cli: missing, run, cleanup: () => {} })).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("cleans up the conversation it opened", async () => {
    const cleanup = vi.fn();
    const onError = vi.fn();
    const result = await oneShot<string>({
      tag: "t",
      cli: ok,
      run: async (opened) => (opened("c1"), answer),
      onError,
      cleanup,
    });
    expect(result).toEqual(answer);
    expect(cleanup).toHaveBeenCalledWith("c1");
    expect(onError).not.toHaveBeenCalled();
  });

  it("turns a failure into null, after onError and cleanup", async () => {
    const calls: string[] = [];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await oneShot<string>({
      tag: "t",
      cli: ok,
      run: async (opened) => {
        opened("c2");
        throw new Error("boom");
      },
      onError: (id) => calls.push(`error ${id}`),
      cleanup: (id) => calls.push(`cleanup ${id}`),
    });
    expect(result).toBeNull();
    expect(calls).toEqual(["error c2", "cleanup c2"]);
  });

  it("has nothing to clean up when it failed before opening one", async () => {
    const cleanup = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = async () => Promise.reject(new Error("no server"));
    expect(await oneShot({ tag: "t", cli: ok, run, cleanup })).toBeNull();
    expect(cleanup).not.toHaveBeenCalled();
  });
});
