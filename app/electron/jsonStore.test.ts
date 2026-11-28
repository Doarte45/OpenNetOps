import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JsonStore, renameWithRetry } from "./jsonStore";

interface Doc {
  items: string[];
}

function docStore(path: string, onCorrupt?: (e: unknown) => void) {
  return new JsonStore<Doc>(path, {
    fallback: () => ({ items: [] }),
    parse: (raw) =>
      raw && typeof raw === "object" && Array.isArray((raw as Doc).items)
        ? (raw as Doc)
        : { items: [] },
    onCorrupt,
    indent: 2,
  });
}

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "jsonstore-"));
  path = join(dir, "doc.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("JsonStore", () => {
  it("reads the fallback when the file is missing, without reporting corruption", async () => {
    const onCorrupt = vi.fn();
    expect(await docStore(path, onCorrupt).read()).toEqual({ items: [] });
    expect(onCorrupt).not.toHaveBeenCalled();
  });

  it("reads the fallback and reports a file that isn't JSON", async () => {
    writeFileSync(path, "{not json");
    const onCorrupt = vi.fn();
    expect(await docStore(path, onCorrupt).read()).toEqual({ items: [] });
    expect(onCorrupt).toHaveBeenCalledOnce();
  });

  it("lets parse() reject a wrong shape", async () => {
    writeFileSync(path, JSON.stringify({ other: 1 }));
    expect(await docStore(path).read()).toEqual({ items: [] });
  });

  it("writes JSON with the configured indent, and compact without one", async () => {
    await docStore(path).write({ items: ["a"] });
    expect(readFileSync(path, "utf-8")).toBe(JSON.stringify({ items: ["a"] }, null, 2));

    const compact = new JsonStore<Doc>(path, { fallback: () => ({ items: [] }), parse: (r) => r as Doc });
    await compact.write({ items: ["b"] });
    expect(readFileSync(path, "utf-8")).toBe('{"items":["b"]}');
  });

  it("does not lose concurrent read-modify-write updates", async () => {
    const store = docStore(path);
    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        store.update((d) => {
          d.items.push(`item-${i}`);
          return d;
        }),
      ),
    );
    const stored = JSON.parse(readFileSync(path, "utf-8")) as Doc;
    expect(stored.items).toHaveLength(50);
    expect(new Set(stored.items).size).toBe(50);
  });

  it("serializes updates from separate store objects on different files independently", async () => {
    const a = docStore(path);
    const b = docStore(join(dir, "other.json"));
    await Promise.all([
      a.update((d) => ({ items: [...d.items, "a"] })),
      b.update((d) => ({ items: [...d.items, "b"] })),
    ]);
    expect((await a.read()).items).toEqual(["a"]);
    expect((await b.read()).items).toEqual(["b"]);
  });

  it("uses a unique temp file per write and leaves none behind", async () => {
    const store = docStore(path);
    // Two stores on the same file stand in for overlapping writers: with a
    // fixed `${path}.tmp` they would write and rename the same temp file.
    const other = docStore(path);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 ? store : other).write({ items: [String(i)] }),
      ),
    );
    expect(readdirSync(dir)).toEqual(["doc.json"]);
    expect((JSON.parse(readFileSync(path, "utf-8")) as Doc).items).toHaveLength(1);
  });

  it("skips the write when update() returns undefined", async () => {
    writeFileSync(path, "{not json");
    const store = docStore(path);
    expect(await store.update(() => undefined)).toEqual({ items: [] });
    // The corrupt file is left as it was until something is written.
    expect(readFileSync(path, "utf-8")).toBe("{not json");
  });

  it("keeps the queue going after a failed operation", async () => {
    const store = docStore(path);
    await expect(
      store.update(() => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await store.update((d) => ({ items: [...d.items, "after"] }));
    expect((await store.read()).items).toEqual(["after"]);
  });

  it("removes the file", async () => {
    const store = docStore(path);
    await store.write({ items: ["x"] });
    await store.remove();
    await store.remove(); // already gone: fine
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("renameWithRetry", () => {
  const errno = (code: string) => Object.assign(new Error(code), { code });

  it("retries a transient EPERM/EBUSY and then succeeds", async () => {
    const fails = [errno("EPERM"), errno("EBUSY")];
    const rename = vi.fn(async () => {
      const e = fails.shift();
      if (e) throw e;
    });
    await renameWithRetry("a", "b", rename, [0, 0, 0]);
    expect(rename).toHaveBeenCalledTimes(3);
  });

  it("gives up after the last retry", async () => {
    const rename = vi.fn(async () => {
      throw errno("EBUSY");
    });
    await expect(renameWithRetry("a", "b", rename, [0, 0])).rejects.toThrow("EBUSY");
    expect(rename).toHaveBeenCalledTimes(3);
  });

  it("does not retry other errors", async () => {
    const rename = vi.fn(async () => {
      throw errno("ENOENT");
    });
    await expect(renameWithRetry("a", "b", rename, [0, 0])).rejects.toThrow("ENOENT");
    expect(rename).toHaveBeenCalledOnce();
  });
});
