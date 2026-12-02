// What covers a live session's terminal while it isn't connected: progress,
// the login form, the Vault prompt, or why it failed.
import { useState, useSyncExternalStore } from "react";
import type { LiveSession, TypedLogin } from "./liveSession";

interface Props {
  session: LiveSession;
  /** Unlock the Vault; resolves true once it is open. */
  requestUnlock(context: string): Promise<boolean>;
}

export function useLiveStatus(session: LiveSession) {
  return useSyncExternalStore(session.subscribe, session.getStatus);
}

export function useLiveBusy(session: LiveSession) {
  return useSyncExternalStore(session.subscribe, session.isBusy);
}

export function SessionOverlay({ session, requestUnlock }: Props) {
  const status = useLiveStatus(session);
  const [typing, setTyping] = useState(false);
  if (status.kind === "connected" || status.kind === "closed") return null;

  let body;
  if (status.kind === "connecting") {
    body = <div className="terminal-overlay-text">Connecting to {session.device}…</div>;
  } else if (status.kind === "needs_login" || typing) {
    body = (
      <LoginForm
        device={session.device}
        error={status.kind === "needs_login" && status.refused ? status.message : null}
        onSubmit={(login) => {
          setTyping(false);
          session.logIn(login);
        }}
        onCancel={typing ? () => setTyping(false) : undefined}
      />
    );
  } else if (status.kind === "locked") {
    body = (
      <>
        <div className="terminal-overlay-text">
          {session.device}’s credential is in the Vault. Unlock it to connect.
        </div>
        <div className="terminal-overlay-actions">
          <button
            className="primary"
            onClick={() =>
              void requestUnlock(`Unlock the Vault to open a terminal on ${session.device}.`).then(
                (ok) => ok && session.retry(),
              )
            }
          >
            Unlock Vault
          </button>
          <button onClick={() => setTyping(true)}>Type a login instead</button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <div className="terminal-overlay-text err">{status.message}</div>
        <div className="terminal-overlay-actions">
          <button className="primary" onClick={() => session.retry()}>
            Retry
          </button>
        </div>
      </>
    );
  }
  return (
    <div className="terminal-overlay">
      <div className="terminal-overlay-card">{body}</div>
    </div>
  );
}

function LoginForm({
  device,
  error,
  onSubmit,
  onCancel,
}: {
  device: string;
  error: string | null;
  onSubmit(login: TypedLogin): void;
  onCancel?(): void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [save, setSave] = useState(true);
  const [ref, setRef] = useState(device);
  return (
    <form
      className="terminal-login"
      onSubmit={(e) => {
        e.preventDefault();
        if (!username.trim()) return;
        onSubmit({ username: username.trim(), password, saveAs: save && ref.trim() ? ref.trim() : null });
      }}
    >
      <div className="terminal-overlay-text">
        {error ? <span className="err">{error}</span> : <>Log in to {device}</>}
      </div>
      <div className="terminal-login-row">
        <input autoFocus placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
        <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      <label className="terminal-login-save">
        <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
        Save to Vault and assign to {device} as
        <input className="terminal-login-ref" value={ref} disabled={!save} onChange={(e) => setRef(e.target.value)} />
      </label>
      <div className="terminal-overlay-actions">
        <button type="submit" className="primary" disabled={!username.trim()}>
          Connect
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
