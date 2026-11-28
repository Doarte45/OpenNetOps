// The sidecar's announce line: {port, token, control_token}. The session
// token goes to the renderer (sidecar:info); the control token, which alone
// can choose the Vault file (POST /creds/unlock), stays in main.

/** What the renderer may know about the sidecar. */
export interface SidecarInfo {
  port: number;
  token: string;
}

export interface SidecarAnnounce {
  info: SidecarInfo;
  controlToken: string;
}

/** Parse one stdout line; null when it isn't the announce. */
export function parseSidecarAnnounce(line: string): SidecarAnnounce | null {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.port !== "number" || typeof r.token !== "string") return null;
  return {
    // Built field by field so nothing else on the line reaches the renderer.
    info: { port: r.port, token: r.token },
    controlToken: typeof r.control_token === "string" ? r.control_token : "",
  };
}
