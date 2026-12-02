// A Terminal session on a real Device: a WebSocket to the sidecar, which
// bridges it to an SSH shell or a GNS3 console (terminal_ws.py). The Device
// does all the echoing and editing; this passes keystrokes and output through.
import { Transcript, type SessionEnd, type SessionHost, type TerminalSession } from "./session";

export type LiveStatus =
  | { kind: "connecting" }
  | { kind: "connected"; transport: "ssh" | "console" }
  /** The Device has no usable credential, or turned the last one down. */
  | { kind: "needs_login"; message: string; refused: boolean }
  /** The Device's credential is in the Vault, which is locked. */
  | { kind: "locked"; message: string }
  | { kind: "failed"; message: string }
  /** The Device ended the session. */
  | { kind: "closed" };

export interface TypedLogin {
  username: string;
  password: string;
  /** Save it to the Vault under this name and assign it, once it works. */
  saveAs: string | null;
}

export interface LiveSessionPorts {
  url: string;
  token: string;
  device: string;
  /** A typed login with `saveAs` got in: store it in the Vault. */
  saveLogin(device: string, login: TypedLogin & { saveAs: string }): void;
}

const SCREEN_LIMIT = 512_000;

export class LiveSession implements TerminalSession {
  private host: SessionHost | null = null;
  private ws: WebSocket | null = null;
  private status: LiveStatus = { kind: "connecting" };
  private busy = false;
  private listeners = new Set<() => void>();
  private size = { cols: 80, rows: 24 };
  private login: TypedLogin | null = null;
  private transcript = new Transcript();
  private screen = "";
  private startedAt = Date.now();
  private everConnected = false;
  private error: string | undefined;
  private disposed = false;

  constructor(private readonly ports: LiveSessionPorts) {}

  get device(): string {
    return this.ports.device;
  }

  /** The current state, for the dock's overlay (stable between changes). */
  getStatus = (): LiveStatus => this.status;
  /** An Operation is using the console, so typing is paused. */
  isBusy = (): boolean => this.busy;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  start(host: SessionHost): void {
    const again = this.host !== null;
    this.host = host;
    if (again) host.write(this.screen);
    else this.connect();
  }

  input(data: string): void {
    if (this.status.kind !== "connected" || this.busy) return;
    this.send({ type: "input", data });
  }

  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
    if (this.status.kind === "connected") this.send({ type: "resize", cols, rows });
  }

  /** Connect with a login typed in the dock. */
  logIn(login: TypedLogin): void {
    this.login = login;
    this.connect();
  }

  /** Try again (after unlocking the Vault, or a failure). */
  retry(): void {
    this.connect();
  }

  /** On a console: type the Device's credential at its login prompt. */
  sendCredential(): void {
    if (this.status.kind === "connected") this.send({ type: "send_credential" });
  }

  dispose(): SessionEnd {
    this.disposed = true;
    this.closeSocket();
    return {
      device: this.ports.device,
      startedAt: this.startedAt,
      endedAt: Date.now(),
      transcript: this.transcript.toString(),
      // A live Device keeps no record of what changed; config mode shows in
      // the transcript.
      changed: false,
      ...(this.error && !this.everConnected ? { error: this.error } : {}),
    };
  }

  private setStatus(status: LiveStatus): void {
    this.status = status;
    for (const fn of this.listeners) fn();
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    for (const fn of this.listeners) fn();
  }

  private show(text: string, record = true): void {
    if (record) this.transcript.add(text);
    this.screen += text;
    if (this.screen.length > SCREEN_LIMIT) this.screen = this.screen.slice(-SCREEN_LIMIT);
    this.host?.write(text);
  }

  private send(msg: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private closeSocket(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
    }
  }

  private connect(): void {
    if (this.disposed) return;
    this.closeSocket();
    this.setBusy(false);
    this.setStatus({ kind: "connecting" });
    const ws = new WebSocket(this.ports.url);
    this.ws = ws;
    const login = this.login;
    ws.onopen = () => {
      const typed = login ? { username: login.username, password: login.password } : {};
      ws.send(JSON.stringify({ type: "open", token: this.ports.token, device: this.ports.device, ...this.size, ...typed }));
    };
    ws.onmessage = (ev) => this.onMessage(JSON.parse(String(ev.data)) as Record<string, unknown>, login);
    // A socket that never opened may report only an error, with no close.
    ws.onerror = () => {
      if (this.ws !== ws || this.status.kind !== "connecting") return;
      this.ws = null;
      this.setStatus({ kind: "failed", message: "Couldn't reach the backend for this terminal." });
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.status.kind === "connected") {
        this.show("\r\n\x1b[2m[connection lost]\x1b[0m\r\n", false);
        this.setStatus({ kind: "failed", message: "The connection was lost." });
      } else if (this.status.kind === "connecting") {
        this.setStatus({ kind: "failed", message: "The sidecar closed the connection." });
      }
    };
  }

  private onMessage(msg: Record<string, unknown>, login: TypedLogin | null): void {
    const message = typeof msg.message === "string" ? msg.message : "";
    switch (msg.type) {
      case "connected": {
        const first = !this.everConnected;
        this.everConnected = true;
        if (!first) this.show("\r\n\x1b[2m[reconnected]\x1b[0m\r\n", false);
        this.setStatus({ kind: "connected", transport: msg.transport === "console" ? "console" : "ssh" });
        if (login?.saveAs) this.ports.saveLogin(this.ports.device, { ...login, saveAs: login.saveAs });
        // Saved (or not wanted) once; a reconnect needn't save it again.
        if (login) this.login = { ...login, saveAs: null };
        return;
      }
      case "output":
        if (typeof msg.data === "string") this.show(msg.data);
        return;
      case "busy":
        this.setBusy(msg.value === true);
        return;
      case "notice":
        this.show(`\r\n\x1b[33m% ${message}\x1b[0m\r\n`, false);
        return;
      case "closed":
        this.closeSocket();
        this.setStatus({ kind: "closed" });
        this.host?.ended();
        return;
      case "error":
        this.closeSocket();
        this.error = message;
        if (msg.code === "needs_credential" || msg.code === "refused") {
          // A refused typed login is asked for again; a refused Vault one too.
          this.login = null;
          this.setStatus({ kind: "needs_login", message, refused: msg.code === "refused" });
        } else if (msg.code === "locked") {
          this.setStatus({ kind: "locked", message });
        } else {
          this.setStatus({ kind: "failed", message });
        }
    }
  }
}
