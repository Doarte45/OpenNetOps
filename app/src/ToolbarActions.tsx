// The right-hand end of the title bar: the Vault lock, the theme toggle and
// the side/agent panel toggles.
import { MOD } from "./editor/shortcuts";
import { ThemeToggle } from "./theme/ThemeToggle";
import { IconLock, IconPanelLeft, IconPanelRight, IconUnlock } from "./ui/icons";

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
