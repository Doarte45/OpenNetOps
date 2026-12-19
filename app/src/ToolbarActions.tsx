// The title bar's centre and right-hand end: the command search box, then the
// Vault lock, the theme toggle, Settings and the terminal, side and agent
// panel toggles.
import { MOD } from "./editor/shortcuts";
import { DESKTOP_ONLY, has } from "./lib/features";
import { openSettings } from "./lib/settingsDialog";
import { useTerminalDock } from "./lib/terminalDock";
import { useSettingsAttention } from "./settings/readiness";
import { ThemeToggle } from "./theme/ThemeToggle";
import { IconLock, IconPanelBottom, IconPanelLeft, IconPanelRight, IconSearch, IconSettings, IconUnlock } from "./ui/icons";

/** Opens the command palette. Its slot sizes it; it narrows, drops the
 *  shortcut hint, then shrinks to an icon as the window does. */
export function CommandSearch({ onOpen }: { onOpen(): void }) {
  return (
    <div className="command-search-slot">
      <button
        className="command-search"
        title={`Search commands (${MOD}+K)`}
        aria-label="Search commands"
        onClick={onOpen}
      >
        <IconSearch size={13} />
        <span className="command-search-label">Search commands</span>
        <span className="kbd">{MOD}+K</span>
      </button>
    </div>
  );
}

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
        disabled={!has("vault")}
        title={
          !has("vault")
            ? `Credential vault: ${DESKTOP_ONLY.toLowerCase()}`
            : p.vaultUnlocked
            ? `Credential vault unlocked — ${p.credentialCount} credential${p.credentialCount === 1 ? "" : "s"} available to the agent`
            : "Credential vault locked — unlock it so the agent can reach real (SSH) devices"
        }
        aria-label={p.vaultUnlocked ? "Credentials unlocked" : "Credentials locked"}
        onClick={p.onVaultClick}
      >
        {p.vaultUnlocked ? <IconUnlock size={14} /> : <IconLock size={14} />}
        <span className="cred-lock-label">{p.vaultUnlocked ? "Credentials unlocked" : "Credentials locked"}</span>
      </button>
      <span className="toolbar-divider" />
      <ThemeToggle />
      {has("settings") && <button
        className="toolbar-icon-btn"
        title={`Settings (${MOD}+,)${settingsAttention ? " — an agent needs attention" : ""}`}
        aria-label="Settings"
        onClick={() => openSettings()}
      >
        <IconSettings />
        {settingsAttention && <span className="settings-gear-dot" />}
      </button>}
      <button
        className={`toolbar-icon-btn${terminalOpen ? " active" : ""}`}
        disabled={!has("terminal")}
        title={has("terminal") ? `${terminalOpen ? "Hide" : "Show"} terminal (${MOD}+J)` : `Device terminals: ${DESKTOP_ONLY.toLowerCase()}`}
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
