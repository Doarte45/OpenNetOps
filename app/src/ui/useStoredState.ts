import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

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
 *  strings can be limited to `allowed`. */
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
  useEffect(() => {
    localStorage.setItem(storageKey, String(value));
  }, [storageKey, value]);
  return [value, setValue] as const;
}
