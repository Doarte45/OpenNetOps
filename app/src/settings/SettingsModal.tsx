// The Settings dialog: app-wide choices made on purpose, one section at a
// time. Per-thread and per-topology state, remembered layout and one-off
// actions (unlocking the Vault, connecting to GNS3) live elsewhere.

import { useEffect } from "react";
import type { ChatSession } from "../agent/chatSessionStore";
import { useHarnessErrors } from "../agent/harnessErrorStore";
import { useSettingsDialog, type SettingsSection } from "../lib/settingsDialog";
import { ModalHeader, ModalOverlay } from "../ui/Modal";
import { AgentsSection } from "./AgentsSection";

const SECTIONS: { id: SettingsSection; label: string }[] = [{ id: "agents", label: "Agents" }];

export function SettingsModal({ onOpenThread }: { onOpenThread(session: ChatSession): void }) {
  const section = useSettingsDialog((s) => s.section);
  const focus = useSettingsDialog((s) => s.harness);
  const { closeSettings, openSettings } = useSettingsDialog.getState();

  // Errors on show now count as seen (the gear's dot goes away), including
  // any that arrive while Settings is open.
  const errors = useHarnessErrors((s) => s.last);
  useEffect(() => useHarnessErrors.getState().markAllSeen(), [errors]);

  const openThread = (session: ChatSession) => {
    closeSettings();
    onOpenThread(session);
  };

  return (
    <ModalOverlay onClose={closeSettings}>
      <div className="modal settings-modal" role="dialog" aria-label="Settings">
        <ModalHeader title="Settings" onClose={closeSettings} />
        <div className="settings-body">
          <nav className="settings-nav" aria-label="Settings sections">
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                className={`settings-nav-item${s.id === section ? " active" : ""}`}
                aria-current={s.id === section ? "page" : undefined}
                onClick={() => openSettings({ section: s.id })}
              >
                {s.label}
              </button>
            ))}
          </nav>
          <div className="settings-content">
            {section === "agents" && <AgentsSection focus={focus} onOpenThread={openThread} />}
          </div>
        </div>
      </div>
    </ModalOverlay>
  );
}
