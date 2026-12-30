/** Whether parsed JSON is a Topology document (`.onops` or `.gns3`). Loading
 *  anything else would show an empty canvas, and the next Save would write
 *  that over the file. */
export function isTopologyDoc(doc: unknown): doc is { name?: unknown; topology: object } {
  if (typeof doc !== "object" || doc === null) return false;
  const { topology } = doc as { topology?: unknown };
  return typeof topology === "object" && topology !== null;
}
