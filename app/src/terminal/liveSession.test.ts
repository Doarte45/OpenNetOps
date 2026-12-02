import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveSession } from "./liveSession";

/** Stands in for the browser WebSocket; tests drive the sidecar's side. */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  reply(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const real = globalThis.WebSocket;
beforeEach(() => {
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = real;
});

function session(saveLogin = vi.fn()) {
  const s = new LiveSession({ url: "ws://x/terminal/ws", token: "tok", device: "R1", saveLogin });
  let screen = "";
  const ended = vi.fn();
  s.resize(100, 30);
  s.start({ write: (t) => (screen += t), ended });
  return { s, ended, saveLogin, screen: () => screen };
}

describe("LiveSession", () => {
  it("opens with the token and size, then passes keystrokes and output through", () => {
    const { s, screen } = session();
    const ws = FakeSocket.last;
    ws.open();
    expect(ws.sent[0]).toEqual({ type: "open", token: "tok", device: "R1", cols: 100, rows: 30 });
    ws.reply({ type: "connected", transport: "ssh" });
    expect(s.getStatus()).toEqual({ kind: "connected", transport: "ssh" });
    ws.reply({ type: "output", data: "R1# " });
    s.input("show ver\r");
    s.resize(120, 40);
    expect(ws.sent.slice(1)).toEqual([
      { type: "input", data: "show ver\r" },
      { type: "resize", cols: 120, rows: 40 },
    ]);
    expect(screen()).toBe("R1# ");
    expect(s.dispose().transcript).toBe("R1# ");
  });

  it("asks for a login, and saves a typed one once it works", () => {
    const { s, saveLogin } = session();
    FakeSocket.last.open();
    FakeSocket.last.reply({ type: "error", code: "needs_credential", message: "no credential" });
    expect(s.getStatus().kind).toBe("needs_login");
    s.logIn({ username: "admin", password: "pw", saveAs: "R1" });
    const ws = FakeSocket.last;
    ws.open();
    expect(ws.sent[0]).toMatchObject({ username: "admin", password: "pw" });
    ws.reply({ type: "connected", transport: "ssh" });
    expect(saveLogin).toHaveBeenCalledWith("R1", { username: "admin", password: "pw", saveAs: "R1" });
  });

  it("pauses typing while an Operation holds the console", () => {
    const { s } = session();
    const ws = FakeSocket.last;
    ws.open();
    ws.reply({ type: "connected", transport: "console" });
    ws.reply({ type: "busy", value: true });
    s.input("x");
    expect(s.isBusy()).toBe(true);
    ws.reply({ type: "busy", value: false });
    s.input("y");
    expect(ws.sent.filter((m) => m.type === "input")).toEqual([{ type: "input", data: "y" }]);
  });

  it("reports a locked Vault and ends when the Device closes", () => {
    const { s, ended } = session();
    FakeSocket.last.open();
    FakeSocket.last.reply({ type: "error", code: "locked", message: "the Vault is locked" });
    expect(s.getStatus().kind).toBe("locked");
    s.retry();
    FakeSocket.last.open();
    FakeSocket.last.reply({ type: "connected", transport: "ssh" });
    FakeSocket.last.reply({ type: "closed" });
    expect(ended).toHaveBeenCalled();
  });
});
