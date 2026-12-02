// Opens a Terminal session on a Device from the inspector.
import { terminalDevices } from "../lib/terminalDevices";
import { useTerminalDock } from "../lib/terminalDock";
import type { NetopsConfig } from "../types/netops";
import { IconTerminal } from "../ui/icons";
import "./openTerminal.css";

export function OpenTerminalButton({ name, netops }: { name: string; netops?: NetopsConfig }) {
  const device = terminalDevices([{ name, netops }])[0];
  if (!device) return null;
  return (
    <button
      type="button"
      className="open-terminal-btn"
      disabled={!!device.unavailable}
      title={device.unavailable ?? `Open a terminal on ${name}`}
      onClick={() => useTerminalDock.getState().openDevice(name)}
    >
      <IconTerminal size={13} />
      Terminal
    </button>
  );
}
