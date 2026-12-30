import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTopology } from "./editor/topologyStore";
import { loadOpenedFile } from "./loadOpenedFile";

const topologyLoaded = vi.fn();
const contents = (name: string) => JSON.stringify({ name, topology: { nodes: [{ node_id: "1", name: "R1" }], links: [] } });

beforeEach(() => {
  topologyLoaded.mockReset();
  vi.stubGlobal("window", { api: { topologyLoaded } });
  loadOpenedFile({ path: "/labs/a.onops", contents: contents("A"), openId: 1 });
});
afterEach(() => vi.unstubAllGlobals());

describe("loadOpenedFile", () => {
  it("loads the file, then tells main", () => {
    expect(useTopology.getState()).toMatchObject({ name: "A", filePath: "/labs/a.onops" });
    expect(topologyLoaded).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each([
    ["isn't JSON", '{"topology": {"nodes": ['],
    ["has nodes that can't be loaded", '{"topology":{"nodes":{"a":1}}}'],
    ["has no topology", '{"hello":"world"}'],
    ["is null", "null"],
  ])("leaves the canvas and save path alone when the file %s", (_, bad) => {
    const before = useTopology.getState();
    expect(() => loadOpenedFile({ path: "/labs/bad.onops", contents: bad, openId: 2 })).toThrow();
    expect(useTopology.getState()).toBe(before);
    expect(topologyLoaded).toHaveBeenCalledTimes(1);
  });
});
