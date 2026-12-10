import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

/** Every mounted useStoredState, by storage key, so they stay in step. */
const listeners = new Map<string, Set<(raw: string) => void>>();

type Stored = string | number | boolean;

function parse<T extends Stored>(raw: string | null, fallback: T, allowed?: readonly T[]): T {
  if (raw === null) return fallback;
  if (typeof fallback === "boolean") return (raw === "true" ? true : raw === "false" ? false : fallback) as T;
  if (typeof fallback === "number") {
    const n = Number(raw);
    return (Number.isFinite(n) && n > 0 ? n : fallback) as T;
  }
  return !allowed || allowed.includes(raw as T) ? (raw as T) : fallback;
}

/** useState remembered across launches in localStorage under
 *  `opennetops.<key>` (per-window UI preferences). Numbers must be positive;
 *  strings can be limited to `allowed`. Components using the same key share
 *  the value. */
export function useStoredState(key: string, fallback: boolean): [boolean, Dispatch<SetStateAction<boolean>>];
export function useStoredState(key: string, fallback: number): [number, Dispatch<SetStateAction<number>>];
export function useStoredState<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
): [T, Dispatch<SetStateAction<T>>];
export function useStoredState<T extends Stored>(key: string, fallback: T, allowed?: readonly T[]) {
  const storageKey = `opennetops.${key}`;
  const [value, setValue] = useState<T>(() => parse(localStorage.getItem(storageKey), fallback, allowed));
  // Hold the latest fallback/allowed without resubscribing on every render.
  const parseRef = useRef((raw: string) => parse(raw, fallback, allowed));
  parseRef.current = (raw: string) => parse(raw, fallback, allowed);

  useEffect(() => {
    const listener = (raw: string) => setValue(parseRef.current(raw));
    let set = listeners.get(storageKey);
    if (!set) listeners.set(storageKey, (set = new Set()));
    set.add(listener);
    return () => void set.delete(listener);
  }, [storageKey]);

  useEffect(() => {
    const raw = String(value);
    localStorage.setItem(storageKey, raw);
    // Other components showing the same setting follow (e.g. a toggle in
    // Settings and the one on the canvas). Equal values don't re-render.
    for (const l of listeners.get(storageKey) ?? []) l(raw);
  }, [storageKey, value]);
  return [value, setValue] as const;
}
