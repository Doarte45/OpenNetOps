import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CliStatus } from "../src/types/api";

type Handler = (e: unknown, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();
const showOpenDialog = vi.fn();
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, h: Handler) => handlers.set(channel, h) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: (...args: unknown[]) => showOpenDialog(...args) },
}));

const { cliHarnessIpc } = await import("./cliHarnessIpc");

const ok: CliStatus = { state: "ok", path: "/bin/tool", version: "1.0.0", tested: "1.0.0", source: "path", outdated: false };

class FakeSession {
  closed = false;
  sent: unknown[][] = [];
  constructor(readonly key: string) {}
  start = vi.fn(async () => ({ resumed: this.key === "old" }));
  async send(...args: unknown[]) {
    this.sent.push(args);
  }
  interrupt = vi.fn(async () => {});
  configure = vi.fn();
  resolveTool = vi.fn();
  close() {
    this.closed = true;
  }
}

const cli = {
  status: vi.fn(async () => ok),
  require: async () => "/bin/tool",
  writeConfiguredPath: vi.fn(async () => {}),
  pathToStore: (p: string) => `${p}.resolved`,
};
/** Set by a test to hold createSession open, as a slow CLI spawn would. */
let gate: Promise<void> | null = null;
const created: FakeSession[] = [];
const onCliChanged = vi.fn();
const onStopAll = vi.fn();
const backend = cliHarnessIpc<FakeSession>({
  harness: "codex",
  name: "Tool",
  cli,
  locate: { title: "Locate the tool", windowsFilter: { name: "Tool", extensions: ["exe"] } },
  catalog: async () => ({ fetchedAt: 0, models: [] }),
  settingsDefaults: { model: { id: "m", name: "M", reasoning: false, vision: false }, favorites: [] },
  createSession: async (req) => {
    const s = new FakeSession(req.key);
    created.push(s);
    if (gate) await gate;
    return s;
  },
  complete: async () => null,
  onCliChanged,
  onStopAll,
});
backend.register();

const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: {} }, ...args);
const start = (key: string) => call("codex:start", { key, systemPrompt: "", tools: [], model: "m", thinkingLevel: "off" });

describe("cliHarnessIpc", () => {
  beforeEach(() => vi.clearAllMocks());

  it("serves every channel under the harness's name", () => {
    expect([...handlers.keys()].every((c) => c.startsWith("codex:"))).toBe(true);
    expect(handlers.has("codex:send") && handlers.has("codex:pickCliPath")).toBe(true);
  });

  it("starts a session, replacing the thread's old one, and routes to it", async () => {
    expect(await start("old")).toEqual({ resumed: true });
    const first = backend.sessions.get("old")!;
    expect(await start("old")).toEqual({ resumed: true });
    expect(first.closed).toBe(true);
    const second = backend.sessions.get("old")!;
    await call("codex:send", "old", "id-1", ["hi"]);
    expect(second.sent).toEqual([["id-1", ["hi"]]]);
    await call("codex:configure", "old", { model: "x", thinkingLevel: "low" });
    expect(second.configure).toHaveBeenCalledWith({ model: "x", thinkingLevel: "low" });
    await call("codex:toolResult", "old", "c1", { content: [] });
    expect(second.resolveTool).toHaveBeenCalledWith("c1", { content: [] });
    await call("codex:close", "old");
    expect(second.closed).toBe(true);
    expect(backend.sessions.has("old")).toBe(false);
  });

  it("closes a session whose start was overtaken by a later start", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const first = start("race");
    const second = start("race");
    gate = null;
    open();
    await expect(first).rejects.toThrow("restarted or closed while it was starting");
    await expect(second).resolves.toEqual({ resumed: false });
    const [a, b] = created.slice(-2);
    expect(a.closed).toBe(true);
    expect(backend.sessions.get("race")).toBe(b);
    expect(b.closed).toBe(false);
  });

  it("closes a session whose thread was closed while it was starting", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const pending = start("gone");
    gate = null;
    await call("codex:close", "gone");
    open();
    await expect(pending).rejects.toThrow("restarted or closed while it was starting");
    expect(created.at(-1)!.closed).toBe(true);
    expect(backend.sessions.has("gone")).toBe(false);
  });

  it("names the harness when the thread has no session", async () => {
    await expect(call("codex:send", "nope", "x")).rejects.toThrow("no Tool thread nope");
    await start("t1");
    await expect(call("codex:compact", "t1")).rejects.toThrow("Tool threads can't be compacted");
    // Interrupting or configuring a thread that's gone is a no-op.
    await call("codex:interrupt", "nope");
  });

  it("forgets a picked path, or stores the one picked in main's own dialog", async () => {
    expect(await call("codex:useAutoDetect")).toBe(ok);
    expect(cli.writeConfiguredPath).toHaveBeenCalledWith(null);
    expect(onCliChanged).toHaveBeenCalledTimes(1);
    expect(cli.status).toHaveBeenCalledWith(true);

    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await call("codex:pickCliPath")).toBeNull();
    expect(onCliChanged).toHaveBeenCalledTimes(1);

    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ["/opt/tool"] });
    expect(await call("codex:pickCliPath")).toBe(ok);
    expect(showOpenDialog.mock.calls.at(-1)![0]).toMatchObject({ title: "Locate the tool" });
    expect(cli.writeConfiguredPath).toHaveBeenLastCalledWith("/opt/tool.resolved");
    expect(onCliChanged).toHaveBeenCalledTimes(2);
  });

  it("closes every session, then the harness's own processes, on stopAll", async () => {
    await start("a");
    await start("b");
    const sessions = [...backend.sessions.values()];
    backend.stopAll();
    expect(sessions.every((s) => s.closed)).toBe(true);
    expect(backend.sessions.size).toBe(0);
    expect(onStopAll).toHaveBeenCalledTimes(1);
  });
});
