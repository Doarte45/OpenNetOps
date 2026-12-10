import { useEffect, useState } from "react";
import { ModalOverlay } from "../ui/Modal";
import { MOD, SHORTCUT_GROUPS } from "./shortcuts";
import { UpdateControls } from "../updates/UpdateControls";

interface Props {
  onClose(): void;
}

/** Read-only reference of every keyboard shortcut, grouped by category.
 *  Reuses the shared `.modal-overlay` shell; Esc or backdrop click closes. */
export function HelpOverlay({ onClose }: Props) {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    window.api.appInfo().then((info) => setVersion(info.version)).catch(() => {});
  }, []);

  return (
    <ModalOverlay onClose={onClose}>
      <div className="help-overlay">
        <div className="help-overlay-header">
          <h2>Keyboard shortcuts</h2>
          <button className="help-overlay-close" onClick={onClose} title="Close (Esc)">
            ✕
          </button>
        </div>
        <div className="help-overlay-groups">
          {SHORTCUT_GROUPS.map((g) => (
            <section key={g.group} className="help-overlay-group">
              <h3>{g.group}</h3>
              {g.items.map((it) => (
                <div key={it.desc} className="help-overlay-row">
                  <span>{it.desc}</span>
                  <span className="kbd">{it.keys}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
        <p className="help-overlay-tip">
          Tip: press <span className="kbd">{MOD}+K</span> for the command palette.
          Right-click the canvas or a device for more actions.
        </p>
        <div className="help-overlay-footer">
          <span>OpenNetOps {version ?? ""}</span>
          <UpdateControls />
          <button onClick={() => void window.api.openLogsFolder()}>Open logs folder</button>
        </div>
      </div>
    </ModalOverlay>
  );
}
