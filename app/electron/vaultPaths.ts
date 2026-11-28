// Which file the Vault is read from or created at is main's decision, like
// .onops paths (topologyPaths.ts). A path is approved only when the user picks
// it in main's native dialog, or when main itself remembered it after a
// successful unlock (vault.json). The renderer can only ask main to unlock an
// approved path: main makes the sidecar call with a control token the renderer
// never sees, so a compromised renderer can't make the sidecar read or create
// a file anywhere else, or reach a network (UNC) path.

import { join } from "node:path";
import type { BrowserWindow, Dialog, IpcMain } from "electron";
import { JsonStore } from "./jsonStore";
import { isNetworkPath, normalizeTopologyPath } from "./topologyPaths";

/** An absolute, local path with no NUL byte. Electron's dialogs return full
 *  drive paths on Windows, so a root-relative "\x" is refused there too. */
export function isUsableVaultPath(p: unknown, platform: string = process.platform): p is string {
  if (typeof p !== "string" || p.includes("\0") || isNetworkPath(p)) return false;
  return platform === "win32" ? /^[A-Za-z]:[\\/]/.test(p) : p.startsWith("/");
}

interface VaultPathFile {
  path: string | null;
}

export function vaultPathStore(path: string): JsonStore<VaultPathFile> {
  return new JsonStore<VaultPathFile>(path, {
    fallback: () => ({ path: null }),
    parse: (raw) => {
      const p = (raw as Partial<VaultPathFile> | null)?.path;
      return { path: typeof p === "string" ? p : null };
    },
    onCorrupt: (e) => console.warn("[main] failed to read vault.json; forgetting the Vault path:", e),
    indent: 2,
  });
}

export class ApprovedVaultPaths {
  private readonly paths = new Set<string>();
  private loaded: Promise<void> | null = null;

  constructor(
    private readonly store: JsonStore<VaultPathFile>,
    private readonly platform: string = process.platform,
  ) {}

  /** Approve a path the user chose in a native dialog. False (and not
   *  approved) for anything but an absolute local path. */
  approve(p: unknown): p is string {
    if (!isUsableVaultPath(p, this.platform)) return false;
    this.paths.add(normalizeTopologyPath(p, this.platform));
    return true;
  }

  async isApproved(p: unknown): Promise<boolean> {
    await this.load();
    return isUsableVaultPath(p, this.platform) && this.paths.has(normalizeTopologyPath(p, this.platform));
  }

  /** The Vault path of the last successful unlock (approved), or null. */
  async remembered(): Promise<string | null> {
    await this.load();
    const { path } = await this.store.read();
    return path !== null && (await this.isApproved(path)) ? path : null;
  }

  /** Remember an approved path as the Vault to offer next time. */
  async remember(p: string): Promise<void> {
    if (!(await this.isApproved(p))) return;
    await this.store.write({ path: p });
  }

  private load(): Promise<void> {
    this.loaded ??= this.store.read().then(({ path }) => {
      this.approve(path);
    });
    return this.loaded;
  }
}

export interface SidecarControl {
  port: number;
  controlToken: string;
}

export type VaultUnlockResult =
  | { ok: true; refs: string[] }
  | { ok: false; error: string };

/** Unlock (or create) the Vault at an approved path through the sidecar,
 *  and remember the path on success. */
export async function unlockVault(
  approved: ApprovedVaultPaths,
  getControl: () => Promise<SidecarControl>,
  req: { path: unknown; password: unknown; createIfMissing: unknown },
  fetchImpl: typeof fetch = fetch,
): Promise<VaultUnlockResult> {
  const { path, password, createIfMissing } = req;
  if (typeof password !== "string" || !password) {
    return { ok: false, error: "Enter the master password." };
  }
  if (typeof path !== "string" || !(await approved.isApproved(path))) {
    return { ok: false, error: "Choose the credential file with Browse… first." };
  }
  let control: SidecarControl;
  try {
    control = await getControl();
  } catch (e) {
    return { ok: false, error: `The sidecar is not running: ${e instanceof Error ? e.message : String(e)}` };
  }
  let res: Response;
  try {
    res = await fetchImpl(`http://127.0.0.1:${control.port}/creds/unlock`, {
      method: "POST",
      headers: { Authorization: `Bearer ${control.controlToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path, password, create_if_missing: createIfMissing === true }),
    });
  } catch (e) {
    return { ok: false, error: `Could not reach the sidecar: ${e instanceof Error ? e.message : String(e)}` };
  }
  const body = (await res.json().catch(() => ({}))) as { detail?: unknown; refs?: unknown };
  if (!res.ok) {
    return { ok: false, error: typeof body.detail === "string" ? body.detail : `HTTP ${res.status}` };
  }
  const refs = Array.isArray(body.refs) ? body.refs.filter((r): r is string => typeof r === "string") : [];
  await approved.remember(path).catch((e) => console.warn("[main] failed to remember the Vault path:", e));
  return { ok: true, refs };
}

/** The Vault IPC: dialog:credPath (approves what the user picks),
 *  vault:remembered and vault:unlock. */
export function registerVaultIpc(deps: {
  ipcMain: IpcMain;
  dialog: Dialog;
  getWindow(): BrowserWindow | null;
  /** Folder offered for a first Vault; created before the dialog opens. */
  defaultDir: string;
  ensureDir(dir: string): void;
  approved: ApprovedVaultPaths;
  getControl(): Promise<SidecarControl>;
}): void {
  const { ipcMain, dialog, approved } = deps;

  ipcMain.handle("dialog:credPath", async (_e, suggested: unknown): Promise<string | null> => {
    const win = deps.getWindow();
    if (!win) return null;
    // Start at the remembered Vault, else the renderer's hint (a path from
    // before main remembered it; only a starting point, the user still
    // confirms), else Documents rather than the working directory, which for
    // an installed build is under Program Files / the install dir.
    let defaultPath = (await approved.remembered()) ?? (isUsableVaultPath(suggested) ? suggested : null);
    if (!defaultPath) {
      deps.ensureDir(deps.defaultDir);
      defaultPath = join(deps.defaultDir, "creds.enc");
    }
    const result = await dialog.showSaveDialog(win, {
      title: "Select / create credential file",
      defaultPath,
      filters: [{ name: "Encrypted credentials", extensions: ["enc"] }],
    });
    const picked = result.canceled ? null : (result.filePath ?? null);
    if (!picked) return null;
    if (!approved.approve(picked)) {
      throw new Error("The credential file must be on a local drive, not a network path.");
    }
    return picked;
  });

  ipcMain.handle("vault:remembered", (): Promise<string | null> => approved.remembered());

  ipcMain.handle(
    "vault:unlock",
    (_e, path: unknown, password: unknown, createIfMissing: unknown): Promise<VaultUnlockResult> =>
      unlockVault(approved, deps.getControl, { path, password, createIfMissing }),
  );
}
