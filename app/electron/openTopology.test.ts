import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenTopology } from "./openTopology";
import { ApprovedTopologyPaths } from "./topologyPaths";

const doc = (name: string) => ({ name, topology: { nodes: [], links: [] } });

let dir: string;
let approved: ApprovedTopologyPaths;
let open: OpenTopology;
/** The save dialog; unanswered unless a test says where to save. */
const pick = vi.fn<() => Promise<string | null>>();

const file = (name: string) => join(dir, name);
const nameIn = async (path: string) => JSON.parse(await readFile(path, "utf-8")).name;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "open-topology-"));
  approved = new ApprovedTopologyPaths();
  open = new OpenTopology(approved);
  pick.mockReset().mockResolvedValue(null);
  await writeFile(file("a.onops"), JSON.stringify(doc("A")));
  await writeFile(file("bad.onops"), "{ not json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** Open a file the renderer manages to load. */
async function openAndLoad(path: string) {
  open.loaded((await open.read(path)).openId);
}

describe("opening", () => {
  it("saves to the opened file once the renderer has loaded it", async () => {
    await openAndLoad(file("a.onops"));
    expect(await open.save(doc("A2"), pick)).toBe(file("a.onops"));
    expect(await nameIn(file("a.onops"))).toBe("A2");
    expect(pick).not.toHaveBeenCalled();
  });

  it("keeps saving to the previous file when the renderer couldn't load the new one", async () => {
    await openAndLoad(file("a.onops"));
    await open.read(file("bad.onops")); // never reported as loaded
    expect(approved.has(file("bad.onops"))).toBe(false);
    expect(await open.save(doc("A2"), pick)).toBe(file("a.onops"));
    expect(await readFile(file("bad.onops"), "utf-8")).toBe("{ not json");
  });

  it("opens a .gns3 project and the example as unsaved", async () => {
    await writeFile(file("p.gns3"), JSON.stringify(doc("P")));
    for (const read of [() => open.read(file("p.gns3")), () => open.read(file("a.onops"), { asUnsaved: true })]) {
      const opened = await read();
      expect(opened.path).toBeNull();
      open.loaded(opened.openId);
      expect(await open.save(doc("X"), pick)).toBeNull();
    }
    expect(pick).toHaveBeenCalledTimes(2);
    expect(await nameIn(file("a.onops"))).toBe("A");
  });

  it("ignores an openId it didn't give out, a path, and one already used", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = await open.read(file("a.onops"));
    open.loaded(a.openId);
    open.reset();
    for (const id of [a.openId, 99, file("a.onops"), undefined]) open.loaded(id);
    await open.save(doc("X"), pick);
    expect(pick).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });
});

describe("saving", () => {
  it("forgets a new path whose first write failed", async () => {
    pick.mockResolvedValue(file("missing/new.onops"));
    await expect(open.save(doc("X"), pick)).rejects.toThrow();
    expect(approved.has(file("missing/new.onops"))).toBe(false);
    await expect(open.save(doc("X"), pick)).rejects.toThrow();
    expect(pick).toHaveBeenCalledTimes(2); // asked again
  });

  it("stays on the open file when Save As fails", async () => {
    await openAndLoad(file("a.onops"));
    pick.mockResolvedValue(file("missing/new.onops"));
    await expect(open.save(doc("X"), pick, true)).rejects.toThrow();
    expect(await open.save(doc("A2"), pick)).toBe(file("a.onops"));
  });

  it("moves to the new file after Save As", async () => {
    await openAndLoad(file("a.onops"));
    pick.mockResolvedValue(file("b.onops"));
    await open.save(doc("B"), pick, true);
    await open.save(doc("B2"), pick);
    expect(await nameIn(file("b.onops"))).toBe("B2");
    expect(await nameIn(file("a.onops"))).toBe("A");
    expect(approved.has(file("b.onops"))).toBe(true);
  });

  it("doesn't give a Topology opened during a save the saved one's path", async () => {
    pick.mockImplementation(async () => {
      open.reset(); // a GNS3 import finished behind the dialog
      return file("b.onops");
    });
    await open.save(doc("B"), pick);
    pick.mockReset().mockResolvedValue(null);
    expect(await open.save(doc("Import"), pick)).toBeNull();
    expect(await nameIn(file("b.onops"))).toBe("B");
  });
});
