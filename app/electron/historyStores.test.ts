import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcMain } from "electron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerHistoryStores } from "./historyStores";

type Handler = (e: unknown, ...args: unknown[]) => Promise<unknown>;

let dir: string;
let handlers: Map<string, Handler>;
let approved: Set<string>;
let stores: ReturnType<typeof registerHistoryStores>;

const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "history-"));
  handlers = new Map();
  approved = new Set(["/a.onops", "/b.onops"]);
  const ipcMain = { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } as unknown as IpcMain;
  stores = registerHistoryStores(ipcMain, dir, (channel, path) => {
    if (path !== null && !approved.has(path)) throw new Error(`${channel}: not approved`);
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PNG = Buffer.from("png-bytes").toString("base64");
const chat = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  title: "t",
  topologyPath: "/a.onops",
  createdAt: 1,
  updatedAt: 1,
  messages: [{ role: "user", content: [{ type: "image", mimeType: "image/png", data: PNG }] }],
  ...over,
});
const op = (over: Record<string, unknown> = {}) => ({
  id: "o1",
  topologyPath: "/a.onops",
  startedAt: 1,
  durationMs: 5,
  source: "agent",
  request: "show version",
  approval: "not_required",
  devices: ["R1"],
  status: "ok",
  batches: [],
  ...over,
});

describe("history stores", () => {
  it("stores chat images beside chats.json and inflates them on list", async () => {
    await call("chats:save", chat());
    expect(readFileSync(join(dir, "chats.json"), "utf-8")).not.toContain(PNG);
    expect(readdirSync(join(dir, "chat-images"))).toHaveLength(1);
    const [listed] = (await call("chats:list")) as ReturnType<typeof chat>[];
    expect(listed.messages[0].content[0]).toMatchObject({ type: "image", data: PNG });
  });

  it("collects images no stored chat references on list", async () => {
    await call("chats:save", chat());
    await call("chats:delete", "c1");
    await call("chats:list");
    expect(readdirSync(join(dir, "chat-images"))).toHaveLength(0);
  });

  it("rejects invalid payloads and unapproved paths", async () => {
    await expect(call("chats:save", { id: 1 })).rejects.toThrow("Invalid chats payload");
    await expect(call("operations:save", op({ topologyPath: "/x.onops" }))).rejects.toThrow("not approved");
    await expect(call("operations:delete", 3)).rejects.toThrow("requires a string id");
  });

  it("replaces a record saved twice and deletes by id", async () => {
    await call("operations:save", op());
    await call("operations:save", op({ request: "again" }));
    expect(await call("operations:list")).toEqual([op({ request: "again" })]);
    await call("operations:delete", "o1");
    expect(await call("operations:list")).toEqual([]);
  });

  it("rebinds records to a new path, bumping chat updatedAt only", async () => {
    await call("chats:save", chat({ messages: [] }));
    await call("operations:save", op());
    await call("chats:rebindPath", "/a.onops", "/b.onops");
    await call("operations:rebindPath", "/a.onops", "/b.onops");
    const [c] = (await call("chats:list")) as { topologyPath: string; updatedAt: number }[];
    const [o] = (await call("operations:list")) as { topologyPath: string; startedAt: number }[];
    expect(c.topologyPath).toBe("/b.onops");
    expect(c.updatedAt).toBeGreaterThan(1);
    expect(o).toMatchObject({ topologyPath: "/b.onops", startedAt: 1 });
    await expect(call("chats:rebindPath", "/b.onops", "/x.onops")).rejects.toThrow("not approved");
  });

  it("reports the topology paths records are bound to", async () => {
    await call("chats:save", chat({ messages: [] }));
    await call("operations:save", op({ topologyPath: "/b.onops" }));
    expect(await stores.persistedTopologyPaths()).toEqual(["/a.onops", "/b.onops"]);
  });

  it("keeps only the newest operations per topology", async () => {
    for (let i = 0; i < 205; i++) await call("operations:save", op({ id: `o${i}`, startedAt: i }));
    const list = (await call("operations:list")) as { startedAt: number }[];
    expect(list).toHaveLength(200);
    expect(Math.min(...list.map((o) => o.startedAt))).toBe(5);
  });
});
