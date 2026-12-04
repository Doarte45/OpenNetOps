// A Terminal session on a Simulated device: the line is edited here and the
// Simulator answers it whole. The session's state lives here between lines,
// so the sidecar keeps none.
import { SidecarError, type SidecarClient, type SimLineState } from "../lib/sidecar";
import { LineEditor, type EditorEvent } from "./lineEditor";
import { Transcript, type SessionEnd, type SessionHost, type TerminalSession } from "./session";

export interface SimSessionPorts {
  sidecar: SidecarClient;
  device: string;
  /** Store the Device's configuration on its Node after a commit. */
  saveConfig(device: string, config: string[]): void;
}

/** Terminal line ends: xterm needs \r\n to return to column 0. */
const SCREEN_LIMIT = 512_000;

const crlf = (s: string) => s.replace(/\r?\n/g, "\r\n");

const errorText = (e: unknown) =>
  e instanceof SidecarError ? e.detail : e instanceof Error ? e.message : String(e);

export class SimSession implements TerminalSession {
  private host: SessionHost | null = null;
  private editor = new LineEditor();
  private state: SimLineState = {};
  private prompt = "";
  private transcript = new Transcript();
  private startedAt = Date.now();
  private changed = false;
  private error: string | undefined;
  private closed = false;
  /** Typed input waiting for the Simulator to answer the line before it. */
  private queue: EditorEvent[] = [];
  private busy = true;
  private screen = "";

  constructor(private readonly ports: SimSessionPorts) {}

  start(host: SessionHost): void {
    const again = this.host !== null;
    this.host = host;
    // A new screen for a running session (the view was remounted): show
    // what the old one showed.
    if (again) host.write(this.screen);
    else void this.send("", false).then(() => this.drain());
  }

  input(data: string): void {
    if (this.closed) return;
    this.queue.push(...this.editor.feed(data));
    if (!this.busy) void this.drain();
  }

  dispose(): SessionEnd {
    this.closed = true;
    this.queue = [];
    return {
      device: this.ports.device,
      startedAt: this.startedAt,
      endedAt: Date.now(),
      transcript: this.transcript.toString(),
      changed: this.changed,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  private write(text: string): void {
    this.transcript.add(text);
    this.show(crlf(text));
  }

  /** Write to the screen, remembering it for a remounted view. */
  private show(text: string): void {
    this.screen += text;
    if (this.screen.length > SCREEN_LIMIT) this.screen = this.screen.slice(-SCREEN_LIMIT);
    this.host?.write(text);
  }

  /** Play editor events in order, waiting for the Simulator's answer to
   *  each entered line before showing what was typed after it. */
  private async drain(): Promise<void> {
    while (this.queue.length && !this.busy && !this.closed) {
      const ev = this.queue.shift()!;
      if (ev.kind === "echo") this.show(ev.text);
      else if (ev.kind === "interrupt") this.write(`^C\n${this.prompt}`);
      else if (ev.kind === "clear") {
        this.show(`\x1b[2J\x1b[H${crlf(this.lastPromptLine())}${this.editor.redraw()}`);
      } else if (ev.kind === "help") {
        this.transcript.add(`${ev.text}\n`);
        this.show("\r\n");
        await this.help(ev.text, ev.redraw);
      } else {
        this.transcript.add(`${ev.text}\n`);
        this.show("\r\n");
        await this.send(ev.text, true);
      }
    }
  }

  private lastPromptLine(): string {
    return this.prompt.split("\n").pop() ?? "";
  }

  /** Ask what may follow `line` (the `?` key), then give the line back to
   *  be finished: the help, the prompt, and the line as it was. */
  private async help(line: string, redraw: string): Promise<void> {
    this.busy = true;
    try {
      const res = await this.ports.sidecar.simLine(this.ports.device, line, this.state, true);
      if (this.closed) return;
      this.write(res.output.endsWith("\n") ? res.output : `${res.output}\n`);
    } catch (e) {
      this.write(`\x1b[31m% ${errorText(e)}\x1b[0m\n`);
    } finally {
      this.busy = false;
    }
    this.write(this.prompt);
    this.show(redraw);
  }

  private async send(line: string, typed: boolean): Promise<void> {
    this.busy = true;
    try {
      const res = await this.ports.sidecar.simLine(this.ports.device, line, this.state);
      if (this.closed) return;
      this.state = res.state;
      this.prompt = res.prompt;
      this.editor.helpKey = res.help_key;
      if (res.config) {
        this.ports.saveConfig(this.ports.device, res.config);
        this.changed = true;
      }
      const out = res.output ? (res.output.endsWith("\n") ? res.output : `${res.output}\n`) : "";
      if (res.closed) {
        this.write(out);
        this.closed = true;
        this.host?.ended();
        return;
      }
      this.write(out + res.prompt);
    } catch (e) {
      const msg = errorText(e);
      if (!typed) this.error = msg;
      this.write(`\x1b[31m% ${msg}\x1b[0m\n${typed ? this.prompt : ""}`);
    } finally {
      this.busy = false;
    }
  }
}
