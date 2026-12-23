// Which file the open Topology is saved to. Main decides it: the renderer gets
// a file's contents with a one-use `openId`, and hands the id back once the
// Topology is on the canvas. Until then Save keeps writing to the old file, so
// a file that can't be read, parsed or loaded is never written over.

import { randomBytes } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { isTopologyDoc } from "../src/lib/topologyDoc";
import type { OpenedFile } from "../src/types/api";
import { renameWithRetry } from "./jsonStore";
import { isOnopsPath, type ApprovedTopologyPaths } from "./topologyPaths";

export function ensureOnopsExt(p: string): string {
  return isOnopsPath(p) ? p : `${p}.onops`;
}

async function writeDoc(filePath: string, doc: unknown): Promise<void> {
  if (!isTopologyDoc(doc)) throw new Error("Invalid topology document");
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(doc, null, 2), "utf-8");
    await renameWithRetry(tmp, filePath);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

export class OpenTopology {
  /** Where Save writes; null while the Topology is unsaved. */
  private path: string | null = null;
  /** Bumped when another Topology is opened, so a save still being written
   *  can't claim the new one's path. */
  private generation = 0;
  private lastOpenId = 0;
  /** Files read for the renderer that it hasn't loaded yet. */
  private readonly pending = new Map<number, string | null>();

  constructor(private readonly approved: Pick<ApprovedTopologyPaths, "add">) {}

  /** Read a file for the renderer to load. Only an .onops file will be saved
   *  back to; anything else (a .gns3 project, the bundled example with
   *  `asUnsaved`) opens as an unsaved Topology, so Save asks for a name. */
  async read(file: string, { asUnsaved = false } = {}): Promise<OpenedFile> {
    const contents = await readFile(file, "utf-8");
    const path = !asUnsaved && isOnopsPath(file) ? file : null;
    const openId = ++this.lastOpenId;
    this.pending.set(openId, path);
    return { path, contents, openId };
  }

  /** The renderer loaded the file it was given as `openId`. */
  loaded(openId: unknown): void {
    const path = this.pending.get(openId as number);
    if (path === undefined) return console.warn("[main] topology:loaded with an unknown openId");
    this.pending.delete(openId as number);
    this.switchTo(path);
    this.approved.add(path);
  }

  /** A new, unsaved Topology is on the canvas. */
  reset(): void {
    this.switchTo(null);
  }

  /** Write `doc` to the open file, or to the one `pickPath` returns when there
   *  is none (or for Save As). Null when the user cancelled. The path is
   *  adopted only once the write succeeded. */
  async save(doc: unknown, pickPath: () => Promise<string | null>, asNew = false): Promise<string | null> {
    const generation = this.generation;
    const path = (asNew ? null : this.path) ?? (await pickPath());
    if (path === null) return null;
    await writeDoc(path, doc);
    this.approved.add(path);
    if (generation === this.generation) this.path = path;
    return path;
  }

  private switchTo(path: string | null): void {
    this.path = path;
    this.generation++;
  }
}
