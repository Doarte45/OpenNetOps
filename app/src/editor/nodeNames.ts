/** `${base}${n}` for the first n >= start that no existing node uses
 *  (case-insensitively), e.g. Router3 when Router1 and Router2 exist. */
export function uniqueNodeName(
  base: string,
  start: number,
  existing: readonly { name: string }[],
): string {
  const taken = new Set(existing.map((n) => n.name.toLowerCase()));
  let i = start;
  while (taken.has(`${base}${i}`.toLowerCase())) i += 1;
  return `${base}${i}`;
}
