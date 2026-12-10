// Settings → GNS3: the saved server, user and remembered password. Saving
// means connecting: the details are kept only once the server accepts them,
// as in the "Open from GNS3 server" dialog.

import { useCallback, useEffect, useState } from "react";
import { useGns3 } from "../gns3/gns3Store";
import { ipcErrorMessage } from "../lib/ipcError";
import { StatusBadge } from "./CliHarnessCard";

type Profile = { url: string; username: string; hasPassword: boolean };

export function Gns3Section({ onOpenGns3 }: { onOpenGns3(): void }) {
  const connectedUrl = useGns3((s) => s.connectedUrl);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState<string | null>(null);

  const load = useCallback(() => {
    void window.api.gns3.getProfile().then((p) => {
      setProfile(p);
      setUrl(p?.url ?? "");
      setUsername(p?.username ?? "");
      setRemember(p ? p.hasPassword || !p.username : true);
      setLoaded(true);
    });
  }, []);
  useEffect(load, [load]);

  async function save() {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    setConnected(null);
    try {
      const res = await window.api.gns3.connect({
        url: url.trim(),
        username: username.trim(),
        password: password || undefined,
        remember,
      });
      useGns3.getState().setConnected(res.url);
      setConnected(`Connected to GNS3 ${res.version} at ${res.url}. Saved.`);
      setPassword("");
      load();
    } catch (e) {
      setError(ipcErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function forget() {
    setBusy(true);
    setError(null);
    setConnected(null);
    try {
      await window.api.gns3.forget();
      setPassword("");
      load();
    } catch (e) {
      setError(ipcErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const passwordHint =
    profile?.hasPassword && profile.url === url.trim() && profile.username === username.trim()
      ? "Remembered — leave empty to keep it"
      : "Leave empty if the server has no login";

  return (
    <div className="settings-section">
      <p className="settings-muted">
        The GNS3 server OpenNetOps connects to when you open a project from it, or reopen a topology imported from it.
      </p>

      <section className="settings-card">
        <div className="settings-card-head">
          <span className="settings-card-title">Saved server</span>
          {loaded && (
            <StatusBadge
              label={!profile ? "None" : connectedUrl === profile.url ? "Connected" : "Saved"}
              tone={!profile ? "muted" : connectedUrl === profile.url ? "ok" : "muted"}
            />
          )}
        </div>
        {profile && (
          <dl className="settings-facts">
            <dt>Server</dt>
            <dd>
              <code>{profile.url}</code>
            </dd>
            <dt>User</dt>
            <dd>{profile.username || <span className="settings-muted">none</span>}</dd>
            <dt>Password</dt>
            <dd>{profile.hasPassword ? "remembered, encrypted on this device" : "not remembered"}</dd>
          </dl>
        )}

        <div className="settings-form">
          <label>
            Server address
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://10.0.0.5:3080" />
          </label>
          <label>
            Username
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void save()}
              placeholder={passwordHint}
              autoComplete="off"
            />
          </label>
          <label className="settings-check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Remember password
          </label>
        </div>
        {error && <p className="settings-note err">{error}</p>}
        {connected && <p className="settings-note">{connected}</p>}
        <div className="settings-actions">
          <button className="approve" onClick={() => void save()} disabled={busy || !url.trim()}>
            {busy ? "Connecting…" : "Connect and save"}
          </button>
          {profile && (
            <button className="reject" onClick={() => void forget()} disabled={busy}>
              Forget saved server
            </button>
          )}
          <button className="reject" onClick={onOpenGns3}>
            Open a project…
          </button>
        </div>
      </section>
    </div>
  );
}
