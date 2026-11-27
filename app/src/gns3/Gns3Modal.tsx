import { useEffect, useMemo, useState } from "react";
import type { Gns3Project } from "../types/api";

interface Props {
  /** Called with the chosen project; resolves once it's on the canvas. */
  onOpenProject(project: Gns3Project, serverUrl: string): Promise<void>;
  /** Close a project on the server; resolves false if the user backed out. */
  onCloseProject(project: Gns3Project): Promise<boolean>;
  /** Project on the canvas right now (not closable from here). */
  currentProjectId: string | null;
  onConnected(serverUrl: string): void;
  onClose(): void;
}

/** Strip Electron's "Error invoking remote method 'x': Error: " prefix. */
function ipcErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

export function Gns3Modal({ onOpenProject, onCloseProject, currentProjectId, onConnected, onClose }: Props) {
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState<"connect" | string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [server, setServer] = useState<{ url: string; version: string } | null>(null);
  const [projects, setProjects] = useState<Gns3Project[]>([]);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Prefill from the last server, and go straight to its project list when
  // the password was remembered.
  useEffect(() => {
    let cancelled = false;
    void window.api.gns3.getProfile().then((p) => {
      if (cancelled || !p) return;
      setUrl(p.url);
      setUsername(p.username);
      setHasSavedPassword(p.hasPassword);
      if (p.hasPassword || !p.username) void connect(p.url, p.username, undefined);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function connect(u: string, user: string, pw: string | undefined) {
    if (!u.trim()) return;
    setBusy("connect");
    setError(null);
    try {
      const res = await window.api.gns3.connect({
        url: u.trim(),
        username: user.trim(),
        password: pw,
        remember,
      });
      setServer({ url: res.url, version: res.version });
      // Main saved or forgot the password to match the checkbox.
      setHasSavedPassword((had) => remember && (!!pw || had));
      setProjects(res.projects);
      setUrl(res.url);
      onConnected(res.url);
    } catch (e) {
      setError(ipcErrorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function open(p: Gns3Project) {
    if (!server) return;
    setBusy(p.project_id);
    setError(null);
    try {
      await onOpenProject(p, server.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      // Also when the open was cancelled (unsaved changes / running agent
      // confirm declined): the modal stays up and its buttons must work.
      setBusy(null);
    }
  }

  async function closeProject(p: Gns3Project) {
    setBusy(`close:${p.project_id}`);
    setError(null);
    try {
      if (await onCloseProject(p)) {
        setProjects((list) =>
          list.map((x) => (x.project_id === p.project_id ? { ...x, status: "closed" } : x)),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects;
  }, [projects, filter]);

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal gns3-modal">
        <div className="gns3-modal-head">
          <h2>Open from GNS3 server</h2>
          <button className="reject" onClick={onClose}>
            Close
          </button>
        </div>

        {!server ? (
          <>
            <p className="gns3-modal-blurb">
              Connect to a GNS3 server to open one of its projects. Devices are reached through
              their GNS3 consoles, so no management IPs are needed.
            </p>
            <label>Server address</label>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="192.168.1.20 or http://gns3.lab:3080"
              autoFocus={!url}
              onKeyDown={(e) => e.key === "Enter" && void connect(url, username, password || undefined)}
            />
            <div className="field-grid">
              <div>
                <label>Username</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="(if auth is enabled)"
                />
              </div>
              <div>
                <label>Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={hasSavedPassword ? "saved" : ""}
                  autoFocus={!!url}
                  onKeyDown={(e) =>
                    e.key === "Enter" && void connect(url, username, password || undefined)
                  }
                />
              </div>
            </div>
            <label className="gns3-remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              <span>Remember password (encrypted with your OS keyring)</span>
            </label>
            {error && <div className="err">{error}</div>}
            <div className="actions">
              <button
                className="approve"
                disabled={!url.trim() || busy !== null}
                onClick={() => void connect(url, username, password || undefined)}
              >
                {busy === "connect" ? "Connecting…" : "Connect"}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="gns3-server-line">
              <span>
                {server.url} · GNS3 {server.version}
              </span>
              <button
                className="link-btn"
                onClick={() => {
                  setServer(null);
                  setProjects([]);
                }}
              >
                Change server
              </button>
            </div>
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`Filter ${projects.length} projects…`}
              autoFocus
            />
            <div className="gns3-project-list">
              {shown.length === 0 && <div className="gns3-empty">No projects match.</div>}
              {shown.map((p) => (
                <div key={p.project_id} className="gns3-project-row">
                  <button
                    className="gns3-project"
                    disabled={busy !== null}
                    onClick={() => void open(p)}
                  >
                    <span className="gns3-project-name">{p.name}</span>
                    <span className={`gns3-project-status ${p.status}`}>
                      {p.project_id === currentProjectId ? "on canvas" : p.status}
                    </span>
                    <span className="gns3-project-open">
                      {busy === p.project_id ? "Opening…" : "Open"}
                    </span>
                  </button>
                  {p.status === "opened" && p.project_id !== currentProjectId && (
                    <button
                      className="gns3-project-close"
                      disabled={busy !== null}
                      title="Close it on the GNS3 server (stops its nodes)"
                      onClick={() => void closeProject(p)}
                    >
                      {busy === `close:${p.project_id}` ? "Closing…" : "Close"}
                    </button>
                  )}
                </div>
              ))}
            </div>
            <p className="gns3-modal-blurb">
              Opening a project also opens it on the GNS3 server (nodes are not started).
              When you move on to another topology, a project opened this way is closed
              again unless some of its nodes are running.
            </p>
            {error && <div className="err">{error}</div>}
          </>
        )}
      </div>
    </div>
  );
}
