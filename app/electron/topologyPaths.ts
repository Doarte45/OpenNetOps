// The set of .onops paths the renderer may name back to main (to reopen, or to
// bind chats to). Paths enter it only through main's own dialogs/saves or from
// the persisted chat store, so a compromised renderer can't use
// topology:openPath / chats:save / chats:rebindPath to read arbitrary files.

/** Windows paths are case-insensitive; elsewhere compare exactly. */
export function normalizeTopologyPath(p: string, platform: string = process.platform): string {
  return platform === "win32" ? p.toLowerCase() : p;
}

export function isOnopsPath(p: unknown): p is string {
  return typeof p === "string" && p.toLowerCase().endsWith(".onops");
}

/** UNC paths (\\host\share) would make Windows authenticate to that host. */
export function isNetworkPath(p: string): boolean {
  return /^[\\/]{2}/.test(p);
}

export class ApprovedTopologyPaths {
  private readonly paths = new Set<string>();

  constructor(private readonly platform: string = process.platform) {}

  /** Approve a path; non-.onops paths are ignored. Network (UNC) paths are
   *  approved like any other: the user picked them in a native dialog, and
   *  chats/operations must still bind to them. (topology:openPath refuses
   *  them on its own, before consulting this set.) */
  add(p: string | null | undefined): void {
    if (!isOnopsPath(p)) return;
    this.paths.add(normalizeTopologyPath(p, this.platform));
  }

  has(p: string): boolean {
    return this.paths.has(normalizeTopologyPath(p, this.platform));
  }

  /** A chat/operation binding is allowed for null (unsaved) or an approved path. */
  allowsBinding(p: string | null): boolean {
    return p === null || this.has(p);
  }
}
