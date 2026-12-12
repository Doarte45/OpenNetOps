import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppFeature } from "../types/api";
import { availableCommands, has } from "./features";

const commands = ["file.open", "file.openExample", "file.openGns3", "edit.undo", "tool.select", "tool.link", "view.terminal", "view.threads", "help.logs"].map((id) => ({ id }));

function build(unavailable?: AppFeature[]) {
  vi.stubGlobal("window", { api: { unavailable } });
}

describe("features", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("has everything in the desktop app", () => {
    build();
    expect(has("vault")).toBe(true);
    expect(availableCommands(commands)).toEqual(commands);
  });

  it("drops the commands a build can't run", () => {
    build(["files", "gns3", "editing", "terminal"]);
    expect(has("vault")).toBe(true);
    expect(has("gns3")).toBe(false);
    expect(availableCommands(commands).map((c) => c.id)).toEqual(["file.openExample", "tool.select", "view.threads"]);
  });
});
