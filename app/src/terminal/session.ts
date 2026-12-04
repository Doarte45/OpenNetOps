// A Terminal session as the dock's terminal view drives it: keystrokes in,
// screen text out. Each kind of connection (Simulated, SSH, console) is one
// implementation.

export interface SessionEnd {
  device: string;
  /** Filled in by the dock from the session's tab. */
  topologyPath?: string | null;
  startedAt: number;
  endedAt: number;
  /** What the session showed on screen, never the keystrokes behind it. */
  transcript: string;
  /** The session changed the Device's configuration. */
  changed: boolean;
  error?: string;
}

export interface SessionHost {
  /** Write to the terminal screen. */
  write(text: string): void;
  /** The session ended on its own (`exit`, connection lost). */
  ended(): void;
}

export interface TerminalSession {
  start(host: SessionHost): void;
  input(data: string): void;
  /** The terminal's size changed (and once before start). */
  resize?(cols: number, rows: number): void;
  /** End the session and say what it did, for the audit record. */
  dispose(): SessionEnd;
}

/** Keeps the last `limit` characters of what a session showed, for audit.
 *  Buffers chunks to avoid O(limit) string slicing on every incoming frame. */
export class Transcript {
  private chunks: string[] = [];
  private total = 0;
  constructor(private readonly limit = 256_000) {}

  add(chunk: string): void {
    if (!chunk) return;
    this.chunks.push(chunk);
    this.total += chunk.length;
    // Compact lazily once buffered chars exceed 2× limit so trimming is amortized O(1).
    if (this.total > this.limit * 2) {
      const joined = this.chunks.join("").slice(-this.limit);
      this.chunks = [joined];
      this.total = joined.length;
    }
  }

  /** Plain text: escape sequences dropped, line ends normalised. */
  toString(): string {
    const raw = this.chunks.join("");
    const bounded = raw.length > this.limit ? raw.slice(-this.limit) : raw;
    return bounded
      .replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[78c=>]/g, "")
      .replace(/\r\n?/g, "\n");
  }
}
