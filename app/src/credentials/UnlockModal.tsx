import { useEffect, useState } from "react";
import type { SidecarClient } from "../lib/sidecar";

interface Props {
  sidecar: SidecarClient;
  /** Why the prompt appeared, e.g. "The agent wants to run commands on r1." */
  context?: string;
  onUnlocked(path: string, refs: string[]): void;
  onCancel(): void;
}

const STORAGE_KEY = "opennetops.credPath";

export function UnlockModal({ sidecar, context, onUnlocked, onCancel }: Props) {
  const [path, setPath] = useState<string>(() => localStorage.getItem(STORAGE_KEY) ?? "");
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

  async function pickFile() {
    const p = await window.api.pickCredPath();
    if (p) setPath(p);
  }

  async function unlock() {
    if (!path || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { refs } = await sidecar.unlockCreds(path, password, createIfMissing);
      localStorage.setItem(STORAGE_KEY, path);
      onUnlocked(path, refs);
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
            onChange={(e) => setPath(e.target.value)}
            placeholder="C:\path\to\creds.enc"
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
