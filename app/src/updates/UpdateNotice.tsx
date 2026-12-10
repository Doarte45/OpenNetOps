// The update notice in NotificationHost's toast stack: offers a newer version,
// shows the download, then tries once to restart into it. If something blocks
// that (updateGate.ts), "Restart to update" stays disabled with the reason and
// the user restarts once it clears: never on its own later, so the app doesn't
// restart the moment an agent turn ends. Closing the notice hides that version
// until the next launch.
import { useEffect, useRef, useState } from "react";
import { IconClose } from "../ui/icons";
import { restartToUpdate, useUpdateBlocker } from "./updateGate";
import { dismissUpdate, initUpdates, useUpdates } from "./updateStore";

export function UpdateNotice() {
  const status = useUpdates((s) => s.status);
  const dismissed = useUpdates((s) => s.dismissed);
  const format = useUpdates((s) => s.settings.format);
  const blocker = useUpdateBlocker();
  const [restarting, setRestarting] = useState(false);
  // The version a restart was already tried for: it's automatic only once.
  const autoTried = useRef<string | null>(null);

  useEffect(initUpdates, []);

  async function restart() {
    setRestarting(true);
    try {
      await restartToUpdate();
    } finally {
      setRestarting(false); // still here: blocked, declined, or it failed
    }
  }

  const readyVersion = status.state === "ready" ? status.version : null;
  useEffect(() => {
    if (!readyVersion || autoTried.current === readyVersion) return;
    autoTried.current = readyVersion;
    void restart();
  }, [readyVersion]);

  if (status.state === "none") return null;
  const { version } = status;
  const closable = status.state === "available" || status.state === "ready" || status.state === "failed";
  if (closable && dismissed === version) return null;

  let message: string;
  let actions: React.ReactNode = null;
  const update = window.api.update;
  switch (status.state) {
    case "available":
      message = `OpenNetOps ${version} is available.`;
      actions = <Action label="Update" onClick={() => void update.download()} />;
      break;
    case "downloading":
      message = `Downloading OpenNetOps ${version}… ${status.percent}%`;
      actions = <Action label="Cancel" plain onClick={() => void update.cancelDownload()} />;
      break;
    case "ready":
      message = blocker ? `OpenNetOps ${version} is ready. ${blocker}` : `OpenNetOps ${version} is ready to install.`;
      actions = <Action label="Restart to update" disabled={!!blocker || restarting} onClick={() => void restart()} />;
      break;
    case "installing":
      message =
        format === "deb" ? `Enter your password to install OpenNetOps ${version}…` : `Installing OpenNetOps ${version}…`;
      break;
    case "failed":
      message = `Updating to OpenNetOps ${version} failed: ${status.message}`;
      actions = (
        <>
          <Action label="Retry" onClick={() => void update.download()} />
          <Action label="Release page" plain onClick={() => void update.openRelease()} />
        </>
      );
      break;
  }

  return (
    <div className={`toast update-notice${status.state === "failed" ? " error" : ""}`} role="status">
      <span className="toast-message">{message}</span>
      {actions}
      {closable && (
        <button className="toast-close" aria-label="Later" title="Later" onClick={() => dismissUpdate(version)}>
          <IconClose size={12} />
        </button>
      )}
    </div>
  );
}

function Action(props: { label: string; onClick(): void; disabled?: boolean; plain?: boolean }) {
  return (
    <button
      className={`btn${props.plain ? "" : " primary"} update-notice-action`}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
}
