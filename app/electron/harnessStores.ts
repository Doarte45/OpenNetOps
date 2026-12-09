// Small JsonStores the agent harnesses keep under userData: the CLI path the
// user picked for a harness, and the chat → harness-session id maps used to
// resume a thread. Created lazily so app.getPath() is read after startup (and
// after a test's mock).

import { app } from "electron";
import { join } from "node:path";
import { JsonStore } from "./jsonStore";

function lazy<T>(make: () => T): () => T {
  let value: T | undefined;
  return () => (value ??= make());
}

/** The executable path the user chose for a harness's CLI (`{ path }`), or
 *  null for auto-detect. Only main writes it, from its own file dialog. */
export function cliPathStore(file: string, tag: string) {
  const store = lazy(
    () =>
      new JsonStore<{ path?: string }>(join(app.getPath("userData"), file), {
        fallback: () => ({}),
        parse: (raw) => {
          const p = raw && typeof raw === "object" ? (raw as { path?: unknown }).path : undefined;
          return typeof p === "string" && p.trim() ? { path: p } : {};
        },
        onCorrupt: (e) => console.warn(`[${tag}] failed to read ${file}:`, e),
        indent: 2,
      }),
  );
  return {
    read: async (): Promise<string | null> => (await store().read()).path ?? null,
    write: (path: string | null): Promise<void> => store().write(path ? { path } : {}),
  };
}

/** A string → string map (chat key → harness thread/session id). */
export function idMapStore(file: string, tag: string) {
  const store = lazy(
    () =>
      new JsonStore<Record<string, string>>(join(app.getPath("userData"), file), {
        fallback: () => ({}),
        parse: (raw) =>
          raw && typeof raw === "object"
            ? (Object.fromEntries(
                Object.entries(raw as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
              ) as Record<string, string>)
            : {},
        onCorrupt: (e) => console.warn(`[${tag}] failed to read ${file}:`, e),
        indent: 2,
      }),
  );
  return {
    get: async (key: string): Promise<string | null> => (await store().read())[key] ?? null,
    set: async (key: string, id: string | null): Promise<void> => {
      await store().update((map) => {
        if (id) map[key] = id;
        else delete map[key];
        return map;
      });
    },
  };
}
