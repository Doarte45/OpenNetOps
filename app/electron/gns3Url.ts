// Mirrors the sidecar's Gns3Server.normalize_url (backend/opennetops_backend/
// gns3.py) so main can compare a typed address ("10.0.0.5") with the
// normalized one it saved ("http://10.0.0.5:3080") when deciding whether a
// remembered password belongs to this server.

const DEFAULT_PORT = 3080;

/** Normalize a GNS3 server address to scheme://host:port, or null if it isn't
 *  a valid http(s) address. IPv6 hosts come back bracketed. */
export function normalizeGns3Url(raw: string): string | null {
  let s = raw.trim().replace(/\/+$/, "");
  if (!s) return null;
  if (!s.includes("://")) {
    // A bare IPv6 literal (::1, fe80::1) has several colons and no brackets.
    if ((s.match(/:/g) ?? []).length > 1 && !s.startsWith("[") && !s.includes("@")) {
      s = `[${s}]`;
    }
    s = `http://${s}`;
  }
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)/.exec(s);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  if (scheme !== "http" && scheme !== "https") return null;
  let authority = m[2];
  const at = authority.lastIndexOf("@");
  if (at !== -1) authority = authority.slice(at + 1);

  let host: string;
  let portStr = "";
  if (authority.startsWith("[")) {
    const end = authority.indexOf("]");
    if (end === -1) return null;
    host = authority.slice(1, end);
    const rest = authority.slice(end + 1);
    if (rest) {
      if (!rest.startsWith(":")) return null;
      portStr = rest.slice(1);
    }
  } else {
    const colon = authority.indexOf(":");
    host = colon === -1 ? authority : authority.slice(0, colon);
    portStr = colon === -1 ? "" : authority.slice(colon + 1);
  }
  host = host.toLowerCase();
  if (!host) return null;
  let port = DEFAULT_PORT;
  if (portStr) {
    if (!/^\d+$/.test(portStr)) return null;
    port = Number(portStr);
    if (port > 65535) return null;
  }
  return `${scheme}://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** True when two addresses name the same server (falls back to an exact
 *  comparison when either can't be normalized). */
export function sameGns3Server(a: string, b: string): boolean {
  const na = normalizeGns3Url(a);
  const nb = normalizeGns3Url(b);
  return na !== null && nb !== null ? na === nb : a.trim() === b.trim();
}
