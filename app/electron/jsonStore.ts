// A JSON document in one file under userData (chats.json, settings.json, ...).
//
// Every read and read-modify-write of one store runs in order through a
// promise queue, so two IPC calls racing (two operations:save, or chats:save
// against chats:rebindPath) can't lose each other's update. Writes go to a
// uniquely named temp file and are renamed over the target, so a crash leaves
// either the old or the new document, and two writers never share a temp file.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface JsonStoreOptions<T> {
  /** The value when the file is missing, unreadable or not valid JSON. */
  fallback(): T;
  /** Turn parsed JSON into a value; return fallback() for a wrong shape. */
  parse(raw: unknown): T;
  /** Called when the file exists but can't be read or parsed. */
  onCorrupt?(error: unknown): void;
  /** JSON.stringify indent; omit for compact output. */
  indent?: number;
}

/** Windows antivirus and indexers briefly hold files open, failing a rename
 *  over them with one of these. */
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRY_DELAYS_MS = [20, 50, 100, 200, 400];

/** rename(), retried a few times on a transient Windows lock. */
export async function renameWithRetry(
  from: string,
  to: string,
  doRename: (from: string, to: string) => Promise<void> = rename,
  delaysMs: readonly number[] = RENAME_RETRY_DELAYS_MS,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await doRename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (attempt >= delaysMs.length || !code || !TRANSIENT_RENAME_CODES.has(code)) throw e;
      await new Promise((r) => setTimeout(r, delaysMs[attempt]));
    }
  }
}

export class JsonStore<T> {
  private queue: Promise<unknown> = Promise.resolve();
  private cache: { value: T } | null = null;

  constructor(
    readonly path: string,
    private readonly options: JsonStoreOptions<T>,
  ) {}

  /** The current value. */
  read(): Promise<T> {
    return this.enqueue(() => this.load());
  }

  /** Replace the value. */
  write(value: T): Promise<void> {
    return this.enqueue(() => this.save(value));
  }

  /** Read, change and write back as one step: no other operation on this
   *  store runs in between. `change` returns the value to write (it may
   *  mutate and return its argument), or undefined to leave the file alone.
   *  Resolves to the value now stored. */
  update(change: (current: T) => T | undefined): Promise<T> {
    return this.enqueue(async () => {
      const current = await this.load();
      try {
        const next = change(current);
        if (next === undefined) return current;
        await this.save(next);
        return next;
      } catch (e) {
        // `change` may have mutated `current` in place before it or `save()`
        // threw; drop the cache so the next call reloads the untouched disk copy.
        this.cache = null;
        throw e;
      }
    });
  }

  /** Delete the file (a later read gets the fallback). */
  remove(): Promise<void> {
    return this.enqueue(async () => {
      this.cache = null;
      await rm(this.path, { force: true });
    });
  }

  private enqueue<R>(op: () => Promise<R>): Promise<R> {
    const run = this.queue.then(op, op);
    // Keep the chain going whether or not this operation failed.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<T> {
    if (this.cache) return this.cache.value;
    let text: string;
    try {
      text = await readFile(this.path, "utf-8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") this.options.onCorrupt?.(e);
      return this.options.fallback();
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      this.options.onCorrupt?.(e);
      return this.options.fallback();
    }
    const parsed = this.options.parse(raw);
    this.cache = { value: parsed };
    return parsed;
  }

  private async save(value: T): Promise<void> {
    const tmp = `${this.path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await mkdir(dirname(this.path), { recursive: true });
    try {
      await writeFile(tmp, JSON.stringify(value, null, this.options.indent), "utf-8");
      await renameWithRetry(tmp, this.path);
      this.cache = { value };
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  }
}
