// The right-hand end of the title bar: the Vault lock, the theme toggle,
// Settings and the terminal, side and agent panel toggles.
import { MOD } from "./editor/shortcuts";
import { openSettings } from "./lib/settingsDialog";
import { useTerminalDock } from "./lib/terminalDock";
import { useSettingsAttention } from "./settings/readiness";
import { ThemeToggle } from "./theme/ThemeToggle";
import { IconLock, IconPanelBottom, IconPanelLeft, IconPanelRight, IconSettings, IconUnlock } from "./ui/icons";

export interface ToolbarActionsProps {
  vaultUnlocked: boolean;
  /** Credentials the unlocked Vault makes available to the agent. */
  credentialCount: number;
  /** Unlock the Vault, or manage its credentials when already unlocked. */
  onVaultClick(): void;
  panelOpen: boolean;
  onTogglePanel(): void;
  agentPanelOpen: boolean;
  onToggleAgentPanel(): void;
  /** Show a dot on the hidden agent panel's toggle while the agent works. */
  agentRunning: boolean;
}

export function ToolbarActions(p: ToolbarActionsProps) {
  const terminalOpen = useTerminalDock((s) => s.open);
  const toggleTerminal = useTerminalDock((s) => s.toggle);
  const settingsAttention = useSettingsAttention();
  return (
    <div className="toolbar-right">
      <button
        className={`toolbar-btn cred-lock${p.vaultUnlocked ? " unlocked" : " locked"}`}
        title={
          p.vaultUnlocked
            ? `Credential vault unlocked — ${p.credentialCount} credential${p.credentialCount === 1 ? "" : "s"} available to the agent`
            : "Credential vault locked — unlock it so the agent can reach real (SSH) devices"
        }
        onClick={p.onVaultClick}
      >
        {p.vaultUnlocked ? <IconUnlock size={14} /> : <IconLock size={14} />}
        <span>{p.vaultUnlocked ? "Credentials unlocked" : "Credentials locked"}</span>
      </button>
      <span className="toolbar-divider" />
      <ThemeToggle />
      <button
        className="toolbar-icon-btn"
        title={`Settings (${MOD}+,)${settingsAttention ? " — an agent needs attention" : ""}`}
        aria-label="Settings"
        onClick={() => openSettings()}
      >
        <IconSettings />
        {settingsAttention && <span className="settings-gear-dot" />}
      </button>
      <button
        className={`toolbar-icon-btn${terminalOpen ? " active" : ""}`}
        title={`${terminalOpen ? "Hide" : "Show"} terminal (${MOD}+J)`}
        aria-label="Toggle terminal"
        aria-pressed={terminalOpen}
        onClick={toggleTerminal}
      >
        <IconPanelBottom filled={terminalOpen} />
      </button>
      <button
        className={`toolbar-icon-btn${p.panelOpen ? " active" : ""}`}
        title={`${p.panelOpen ? "Hide" : "Show"} side panel (${MOD}+B)`}
        aria-label="Toggle side panel"
        aria-pressed={p.panelOpen}
        onClick={p.onTogglePanel}
      >
        <IconPanelLeft filled={p.panelOpen} />
      </button>
      <button
        className={`toolbar-icon-btn${p.agentPanelOpen ? " active" : ""}`}
        title={`${p.agentPanelOpen ? "Hide" : "Show"} agent panel (${MOD}+Alt+B)`}
        aria-label="Toggle agent panel"
        aria-pressed={p.agentPanelOpen}
        onClick={p.onToggleAgentPanel}
      >
        <IconPanelRight filled={p.agentPanelOpen} />
        {!p.agentPanelOpen && p.agentRunning && <span className="agent-panel-toggle-dot" />}
      </button>
    </div>
  );
}
