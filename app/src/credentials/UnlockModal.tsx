import { useEffect, useState } from "react";

interface Props {
  /** Why the prompt appeared, e.g. "The agent wants to run commands on r1." */
  context?: string;
  onUnlocked(path: string, refs: string[]): void;
  onCancel(): void;
}

/** Where the renderer kept the Vault path before Electron main remembered
 *  it. Now only a starting point for the file dialog. */
const LEGACY_STORAGE_KEY = "opennetops.credPath";

function legacyPath(): string | undefined {
  try {
    return localStorage.getItem(LEGACY_STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function UnlockModal({ context, onUnlocked, onCancel }: Props) {
  // Main decides which file the Vault is: the one it remembered from the last
  // unlock, or one the user picks in its native dialog. The path can't be typed.
  const [path, setPath] = useState<string>("");
  const [password, setPassword] = useState("");
  const [createIfMissing, setCreateIfMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  useEffect(() => {
    let live = true;
    window.api
      .rememberedCredPath()
      .then((p) => {
        if (live && p) setPath((cur) => cur || p);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  async function pickFile() {
    setError(null);
    try {
      const p = await window.api.pickCredPath(path || legacyPath());
      if (p) setPath(p);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function unlock() {
    if (!path || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.api.unlockCreds(path, password, createIfMissing);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      try {
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        /* storage unavailable: nothing to clean up */
      }
      onUnlocked(path, result.refs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <div className="modal">
        <h2>Unlock credential store</h2>
        {context && <p style={{ fontSize: 12 }}>{context}</p>}
        <p style={{ fontSize: 12, opacity: 0.7 }}>
          The credential file holds SSH usernames and passwords for your devices,
          encrypted with a master password. The agent never sees these — only the
          local sidecar uses them to log into devices.
        </p>

        <label>Credential file</label>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            value={path}
            readOnly
            placeholder="Choose a file with Browse…"
            title={path || undefined}
          />
          <button className="reject" onClick={pickFile}>Browse…</button>
        </div>

        <label>Master password</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          onKeyDown={(e) => e.key === "Enter" && unlock()}
        />

        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 12 }}>
          <input
            type="checkbox"
            checked={createIfMissing}
            onChange={(e) => setCreateIfMissing(e.target.checked)}
            style={{ width: "auto" }}
          />
          <span style={{ fontSize: 12 }}>create a new credential file if it doesn't exist</span>
        </label>

        {error && <div className="err">{error}</div>}

        <div className="actions">
          <button className="reject" onClick={onCancel}>
            Cancel
          </button>
          <button className="approve" onClick={unlock} disabled={!path || !password || busy}>
            {busy ? "Unlocking…" : "Unlock"}
          </button>
        </div>
      </div>
    </div>
  );
}
