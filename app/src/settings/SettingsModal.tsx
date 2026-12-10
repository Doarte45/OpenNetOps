// The Settings dialog: app-wide choices made on purpose, one section at a
// time. Per-thread and per-topology state, remembered layout and one-off
// actions (unlocking the Vault, connecting to GNS3) live elsewhere.

import { useEffect } from "react";
import { useHarnessErrors } from "../agent/harnessErrorStore";
import { useSettingsDialog, type SettingsActions, type SettingsSection } from "../lib/settingsDialog";
import { ModalHeader, ModalOverlay } from "../ui/Modal";
import { AgentsSection } from "./AgentsSection";
import { AboutSection, AppearanceSection, VaultSection } from "./AppSections";
import { Gns3Section } from "./Gns3Section";

const SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "agents", label: "Agents" },
  { id: "gns3", label: "GNS3" },
  { id: "vault", label: "Vault" },
  { id: "appearance", label: "Appearance" },
  { id: "about", label: "About" },
];

export function SettingsModal({ actions }: { actions: SettingsActions }) {
  const section = useSettingsDialog((s) => s.section);
  const focus = useSettingsDialog((s) => s.harness);
  const { closeSettings, openSettings } = useSettingsDialog.getState();

  // Errors on show now count as seen (the gear's dot goes away), including
  // any that arrive while Settings is open.
  const errors = useHarnessErrors((s) => s.last);
  useEffect(() => useHarnessErrors.getState().markAllSeen(), [errors]);

  /** Close Settings, then do something outside it. */
  const leave =
    <A extends unknown[]>(run: (...args: A) => void) =>
    (...args: A) => {
      closeSettings();
      run(...args);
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
            {section === "agents" && <AgentsSection focus={focus} onOpenThread={leave(actions.openThread)} />}
            {section === "gns3" && <Gns3Section onOpenGns3={leave(actions.openGns3)} />}
            {section === "vault" && <VaultSection onOpenVault={leave(actions.openVault)} />}
            {section === "appearance" && <AppearanceSection />}
            {section === "about" && <AboutSection />}
          </div>
        </div>
      </div>
    </ModalOverlay>
  );
}
