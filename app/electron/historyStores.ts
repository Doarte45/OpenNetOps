// Persisted chats (chats.json) and the operation audit log (operations.json).
//
// Both are lists of records keyed by topology path, each in one JsonStore file
// under userData (updates serialized, writes atomic). The renderer owns their
// lifecycle; main is the durable store. Retention is capped per topology
// (pruneStore.ts), applied on save, list and rebind. The renderer may briefly
// hold evicted records in memory until next launch; deleting an evicted id is
// a harmless no-op.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { IpcMain } from "electron";
import type { ChatSessionRecord } from "../src/types/api";
import { collectImageRefs, dehydrateMessages, inflateMessages, refForImage } from "./chatImages";
import { JsonStore } from "./jsonStore";
import { isAgentHarness } from "../src/types/harness";
import { isOperationRecord } from "./operationRecord";
import { MAX_CHAT_SESSIONS_PER_TOPOLOGY, MAX_OPERATIONS_PER_TOPOLOGY, pruneByTopologyPath } from "./pruneStore";

interface TopologyRecord {
  id: string;
  topologyPath: string | null;
}

interface RecordStoreOptions<T extends TopologyRecord> {
  ipcMain: IpcMain;
  /** IPC prefix: `<channel>:list`, `:save`, `:delete`, `:rebindPath`. */
  channel: string;
  file: string;
  /** The file's top-level array property. */
  field: string;
  isValid(v: unknown): v is T;
  /** Timestamp the per-topology cap keeps the newest of. */
  age(item: T): number;
  maxPerTopology: number;
  /** Throws unless main approved `path` for this binding. */
  assertApprovedBinding(channel: string, path: string | null): void | Promise<void>;
  /** Applied to a record before it is stored / after it is read back. */
  toStored?(item: T): T;
  fromStored?(item: T): T;
  /** Runs inside the list update with the records that are kept. */
  onList?(items: T[]): void;
  /** Applied to each record moved to a new path. */
  onRebind?(item: T): void;
}

/** Registers the store's IPC handlers; returns a reader of the topology
 *  paths its records are bound to. */
function registerRecordStore<T extends TopologyRecord>(o: RecordStoreOptions<T>): () => Promise<string[]> {
  type File = Record<string, T[]>;
  const store = new JsonStore<File>(o.file, {
    fallback: () => ({ [o.field]: [] }),
    parse: (raw) =>
      raw && typeof raw === "object" && Array.isArray((raw as File)[o.field]) ? (raw as File) : { [o.field]: [] },
    onCorrupt: (e) => console.warn(`[main] failed to parse ${basename(o.file)}; starting empty:`, e),
  });
  const prune = (items: T[]) => pruneByTopologyPath(items, (r) => r.topologyPath, o.age, o.maxPerTopology);
  const fromStored = o.fromStored ?? ((r: T) => r);
  const toStored = o.toStored ?? ((r: T) => r);

  o.ipcMain.handle(`${o.channel}:list`, async (): Promise<T[]> => {
    const items = (
      await store.update((file) => {
        const pruned = prune(file[o.field]);
        o.onList?.(pruned.items);
        // Also a one-time cleanup of legacy oversized files at hydration.
        return pruned.changed ? { [o.field]: pruned.items } : undefined;
      })
    )[o.field];
    return items.map(fromStored);
  });

  o.ipcMain.handle(`${o.channel}:save`, async (_e, record: unknown): Promise<void> => {
    if (!o.isValid(record)) throw new Error(`Invalid ${o.channel} payload`);
    await o.assertApprovedBinding(`${o.channel}:save`, record.topologyPath);
    await store.update((file) => {
      const items = file[o.field];
      const stored = toStored(record);
      const idx = items.findIndex((r) => r.id === stored.id);
      if (idx === -1) items.push(stored);
      else items[idx] = stored;
      return { [o.field]: prune(items).items };
    });
  });

  o.ipcMain.handle(`${o.channel}:saveMany`, async (_e, records: unknown): Promise<void> => {
    if (!Array.isArray(records)) throw new Error(`Invalid ${o.channel}:saveMany payload`);
    const valid: T[] = [];
    for (const r of records) {
      if (!o.isValid(r)) throw new Error(`Invalid ${o.channel} payload`);
      await o.assertApprovedBinding(`${o.channel}:saveMany`, r.topologyPath);
      valid.push(r);
    }
    if (valid.length === 0) return;
    await store.update((file) => {
      const items = file[o.field];
      const indexById = new Map(items.map((r, i) => [r.id, i]));
      for (const r of valid) {
        const stored = toStored(r);
        const idx = indexById.get(stored.id);
        if (idx === undefined) {
          indexById.set(stored.id, items.length);
          items.push(stored);
        } else {
          items[idx] = stored;
        }
      }
      return { [o.field]: prune(items).items };
    });
  });

  o.ipcMain.handle(`${o.channel}:delete`, async (_e, id: unknown): Promise<void> => {
    if (typeof id !== "string") throw new Error(`${o.channel}:delete requires a string id`);
    await store.update((file) => {
      const next = file[o.field].filter((r) => r.id !== id);
      return next.length !== file[o.field].length ? { [o.field]: next } : undefined;
    });
  });

  o.ipcMain.handle(`${o.channel}:deleteMany`, async (_e, ids: unknown): Promise<void> => {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      throw new Error(`${o.channel}:deleteMany requires string ids`);
    }
    if (ids.length === 0) return;
    const doomed = new Set(ids);
    await store.update((file) => {
      const next = file[o.field].filter((r) => !doomed.has(r.id));
      return next.length !== file[o.field].length ? { [o.field]: next } : undefined;
    });
  });

  o.ipcMain.handle(`${o.channel}:rebindPath`, async (_e, oldPath: unknown, newPath: unknown): Promise<void> => {
    if (oldPath !== null && typeof oldPath !== "string") {
      throw new Error(`${o.channel}:rebindPath oldPath must be string or null`);
    }
    if (typeof newPath !== "string") throw new Error(`${o.channel}:rebindPath newPath must be a string`);
    await o.assertApprovedBinding(`${o.channel}:rebindPath`, newPath);
    await store.update((file) => {
      let changed = false;
      for (const r of file[o.field]) {
        if (r.topologyPath !== oldPath) continue;
        r.topologyPath = newPath;
        o.onRebind?.(r);
        changed = true;
      }
      // Rebinding can merge one group into another and push it over the cap.
      return changed ? { [o.field]: prune(file[o.field]).items } : undefined;
    });
  });

  return async () =>
    (await store.read())[o.field].flatMap((r) => (typeof r?.topologyPath === "string" ? [r.topologyPath] : []));
}

function isUsageTotals(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  const u = v as Record<string, unknown>;
  return typeof u.input === "number" && typeof u.output === "number" && typeof u.cost === "number";
}

function isChatSession(v: unknown): v is ChatSessionRecord {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.id === "string" &&
    typeof s.title === "string" &&
    (s.topologyPath === null || typeof s.topologyPath === "string") &&
    typeof s.createdAt === "number" &&
    typeof s.updatedAt === "number" &&
    Array.isArray(s.messages) &&
    (s.titleGenerated === undefined || typeof s.titleGenerated === "boolean") &&
    (s.carriedUsage === undefined || isUsageTotals(s.carriedUsage)) &&
    (s.status === undefined || s.status === "open" || s.status === "settled") &&
    (s.settledAt === undefined || typeof s.settledAt === "number") &&
    (s.harness === undefined || isAgentHarness(s.harness))
  );
}

/** Attached images live beside chats.json as content-addressed files
 *  (chatImages.ts): save swaps their data for refs, list swaps it back. The
 *  renderer always sends images inline, so a save re-creates any file the
 *  startup GC removed. */
function chatImageFiles(dir: string) {
  // Small byte-bounded read cache for inflating stored refs; avoids duplicating
  // multi-MB base64 strings as Map keys on save.
  const MAX_CACHE_BYTES = 8 * 1024 * 1024;
  const refToData = new Map<string, string>();
  let cachedBytes = 0;
  const cacheRef = (ref: string, data: string) => {
    if (data.length > MAX_CACHE_BYTES) return;
    if (refToData.has(ref)) return;
    while (cachedBytes + data.length > MAX_CACHE_BYTES && refToData.size > 0) {
      const oldest = refToData.keys().next().value;
      if (oldest === undefined) break;
      cachedBytes -= refToData.get(oldest)?.length ?? 0;
      refToData.delete(oldest);
    }
    refToData.set(ref, data);
    cachedBytes += data.length;
  };
  return {
    /** Write an image (base64) unless it is already stored; returns its ref. */
    put(data: string, mimeType: string): string {
      const bytes = Buffer.from(data, "base64");
      const ref = refForImage(bytes, mimeType);
      const p = join(dir, ref);
      if (!existsSync(p)) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(`${p}.tmp`, bytes);
        renameSync(`${p}.tmp`, p);
      }
      cacheRef(ref, data);
      return ref;
    },
    /** Base64 data for a ref (validated by inflateMessages), or null if gone. */
    get(ref: string): string | null {
      const cached = refToData.get(ref);
      if (cached !== undefined) return cached;
      const p = join(dir, ref);
      try {
        if (!existsSync(p)) return null;
        const data = readFileSync(p).toString("base64");
        cacheRef(ref, data);
        return data;
      } catch (e) {
        console.warn(`[main] failed to read chat image ${ref}:`, e);
        return null;
      }
    },
    /** Delete files no stored session references (and stray .tmp files). */
    gc(keep: Set<string>): void {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        if (keep.has(name)) continue;
        try {
          rmSync(join(dir, name));
          const old = refToData.get(name);
          if (old !== undefined) {
            cachedBytes -= old.length;
            refToData.delete(name);
          }
        } catch (e) {
          console.warn(`[main] failed to remove orphaned chat image ${name}:`, e);
        }
      }
    },
  };
}

export function registerHistoryStores(
  ipcMain: IpcMain,
  userData: string,
  assertApprovedBinding: (channel: string, path: string | null) => void | Promise<void>,
): { persistedTopologyPaths(): Promise<string[]> } {
  const images = chatImageFiles(join(userData, "chat-images"));
  const chatPaths = registerRecordStore<ChatSessionRecord>({
    ipcMain,
    channel: "chats",
    file: join(userData, "chats.json"),
    field: "sessions",
    isValid: isChatSession,
    age: (s) => s.updatedAt,
    maxPerTopology: MAX_CHAT_SESSIONS_PER_TOPOLOGY,
    assertApprovedBinding,
    toStored: (s) => ({ ...s, messages: dehydrateMessages(s.messages, images.put) }),
    fromStored: (s) => ({ ...s, messages: inflateMessages(s.messages, images.get) }),
    // The renderer lists once, at startup, so orphaned images are collected
    // here (inside the update, so a racing save's images survive).
    onList: (sessions) => images.gc(collectImageRefs(sessions)),
    onRebind: (s) => {
      s.updatedAt = Date.now();
    },
  });
  const operationPaths = registerRecordStore({
    ipcMain,
    channel: "operations",
    file: join(userData, "operations.json"),
    field: "operations",
    isValid: isOperationRecord,
    age: (o) => o.startedAt,
    maxPerTopology: MAX_OPERATIONS_PER_TOPOLOGY,
    assertApprovedBinding,
  });
  return {
    persistedTopologyPaths: async () => {
      const [c, o] = await Promise.all([chatPaths(), operationPaths()]);
      return [...c, ...o];
    },
  };
}
