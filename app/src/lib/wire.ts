// Reading JSON payloads from the harness CLIs (codex app-server, agy acp,
// Claude Code) without `any`: walk a path through unknown values and check
// the leaf type. Shared by electron/ and the renderer.

export type Params = Record<string, unknown>;

/** The value at `keys` under `v`, or undefined where the path breaks. */
export function at(v: unknown, ...keys: string[]): unknown {
  let cur = v;
  for (const k of keys) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export function strAt(v: unknown, ...keys: string[]): string | undefined {
  const x = at(v, ...keys);
  return typeof x === "string" ? x : undefined;
}

export function numAt(v: unknown, ...keys: string[]): number | undefined {
  const x = at(v, ...keys);
  return typeof x === "number" && Number.isFinite(x) ? x : undefined;
}

/** A JSON object, or undefined. */
export function objAt(v: unknown, ...keys: string[]): Params | undefined {
  const x = at(v, ...keys);
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Params) : undefined;
}
