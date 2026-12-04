// Local line editing for a Terminal session whose Device answers whole lines
// (a Simulated device): the terminal echoes and edits the line itself and
// sends it on Enter, with ↑/↓ history. Pure: it turns typed data into what to
// write back to the terminal and which lines were entered.

export type EditorEvent =
  | { kind: "echo"; text: string }
  | { kind: "line"; text: string }
  /** Ctrl+C: the line was abandoned. */
  | { kind: "interrupt" }
  /** Ctrl+L: clear the screen and redraw the prompt and line. */
  | { kind: "clear" }
  /** `?` where it asks for help (see helpKey): the line up to the cursor,
   *  and what redraws the line as it was, since it stays in the editor. */
  | { kind: "help"; text: string; redraw: string };

const HISTORY_LIMIT = 200;

export class LineEditor {
  private buf = "";
  private cur = 0;
  private history: string[] = [];
  /** Where ↑/↓ is in history; history.length means the line being typed. */
  private hIdx = 0;
  private draft = "";
  /** `?` asks for help as you type (VyOS) instead of typing a `?`. */
  helpKey = false;

  get line(): string {
    return this.buf;
  }

  /** What redraws the line from the prompt with the cursor in place. */
  redraw(): string {
    const back = this.buf.length - this.cur;
    return this.buf + (back > 0 ? `\x1b[${back}D` : "");
  }

  feed(data: string): EditorEvent[] {
    const out: EditorEvent[] = [];
    let i = 0;
    while (i < data.length) {
      const seq = /^\x1b(?:\[[0-9;]*[A-Za-z~]|O[A-Za-z])/.exec(data.slice(i));
      if (seq) {
        this.escape(seq[0], out);
        i += seq[0].length;
        continue;
      }
      const ch = data[i++];
      if (ch === "\r" || ch === "\n") {
        if (ch === "\n" && data[i - 2] === "\r") continue; // \r\n from a paste
        const line = this.buf;
        if (line.trim() && this.history[this.history.length - 1] !== line) {
          this.history.push(line);
          if (this.history.length > HISTORY_LIMIT) this.history.shift();
        }
        this.reset();
        out.push({ kind: "line", text: line });
      } else if (ch === "\x7f" || ch === "\b") {
        if (this.cur > 0) this.edit(this.buf.slice(0, this.cur - 1) + this.buf.slice(this.cur), this.cur - 1, out);
      } else if (ch === "\x03") {
        this.reset();
        out.push({ kind: "interrupt" });
      } else if (ch === "\x0c") {
        out.push({ kind: "clear" });
      } else if (ch === "\x01") {
        this.move(0, out);
      } else if (ch === "\x05") {
        this.move(this.buf.length, out);
      } else if (ch === "\x15") {
        this.edit(this.buf.slice(this.cur), 0, out);
      } else if (ch === "?" && this.helpKey) {
        out.push({ kind: "help", text: this.buf.slice(0, this.cur), redraw: this.redraw() });
      } else if (ch === "\t") {
        this.insert(" ", out);
      } else if (ch >= " ") {
        this.insert(ch, out);
      }
    }
    return out;
  }

  private reset(): void {
    this.buf = "";
    this.cur = 0;
    this.hIdx = this.history.length;
    this.draft = "";
  }

  private escape(seq: string, out: EditorEvent[]): void {
    const key = seq.replace(/^\x1b(\[|O)/, "");
    if (key === "A") this.recall(-1, out);
    else if (key === "B") this.recall(1, out);
    else if (key === "C") this.move(Math.min(this.cur + 1, this.buf.length), out);
    else if (key === "D") this.move(Math.max(this.cur - 1, 0), out);
    else if (key === "H" || key === "1~") this.move(0, out);
    else if (key === "F" || key === "4~") this.move(this.buf.length, out);
    else if (key === "3~" && this.cur < this.buf.length) {
      this.edit(this.buf.slice(0, this.cur) + this.buf.slice(this.cur + 1), this.cur, out);
    }
  }

  private insert(text: string, out: EditorEvent[]): void {
    this.edit(this.buf.slice(0, this.cur) + text + this.buf.slice(this.cur), this.cur + text.length, out);
  }

  private recall(step: number, out: EditorEvent[]): void {
    const next = this.hIdx + step;
    if (next < 0 || next > this.history.length) return;
    if (this.hIdx === this.history.length) this.draft = this.buf;
    this.hIdx = next;
    const line = next === this.history.length ? this.draft : this.history[next];
    this.edit(line, line.length, out);
  }

  private move(to: number, out: EditorEvent[]): void {
    if (to === this.cur) return;
    const d = to - this.cur;
    this.cur = to;
    out.push({ kind: "echo", text: d > 0 ? `\x1b[${d}C` : `\x1b[${-d}D` });
  }

  /** Replace the line and put the cursor at `cur`, redrawing from the
   *  line's start (assumes the line fits on one row). */
  private edit(buf: string, cur: number, out: EditorEvent[]): void {
    const home = this.cur > 0 ? `\x1b[${this.cur}D` : "";
    this.buf = buf;
    this.cur = cur;
    out.push({ kind: "echo", text: `${home}\x1b[K${this.redraw()}` });
  }
}
