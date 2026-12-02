// The dock under the canvas that holds the user's Terminal sessions, one tab
// per Device (see docs/adr/0002-terminal-sessions.md).
import { useCallback, useEffect, useRef, useState } from "react";
import type { SidecarClient } from "../lib/sidecar";
import { useTerminalDock, type TerminalTab } from "../lib/terminalDock";
import { IconClose, IconPlus } from "../ui/icons";
import { useStoredState } from "../ui/useStoredState";
import { DevicePicker } from "./DevicePicker";
import { TRANSPORT_LABEL, type TerminalDevice } from "../lib/terminalDevices";
import type { SessionEnd, TerminalSession } from "./session";
import { SimSession } from "./simSession";
import { TerminalView } from "./TerminalView";
import "./terminal.css";

interface Props {
  sidecar: SidecarClient | null;
  devices: TerminalDevice[];
  /** Store a Simulated device's configuration on its Node after a commit. */
  saveSimConfig(device: string, config: string[]): void;
  /** A session closed: record it in the audit history. */
  onSessionEnd(end: SessionEnd): void;
}

const MIN_HEIGHT = 120;

export function TerminalDock({ sidecar, devices, saveSimConfig, onSessionEnd }: Props) {
  const { open, tabs, activeId, openDevice, activate, closeTab, setOpen } = useTerminalDock();
  const [height, setHeight] = useStoredState("terminalHeight", 260);
  const [pickerOpen, setPickerOpen] = useState(false);
  const sessions = useRef(new Map<string, { session: TerminalSession; tab: TerminalTab }>());
  const dockRef = useRef<HTMLElement>(null);
  const [, rerender] = useState(0);
  const onEndRef = useRef(onSessionEnd);
  const saveRef = useRef(saveSimConfig);
  useEffect(() => {
    onEndRef.current = onSessionEnd;
    saveRef.current = saveSimConfig;
  }, [onSessionEnd, saveSimConfig]);

  // Start a session for each new tab; end the sessions of closed ones. Each
  // entry keeps its tab as last seen, so a session ended because another
  // Topology opened is still recorded under the one it ran on.
  useEffect(() => {
    const map = sessions.current;
    let added = false;
    for (const tab of tabs) {
      const entry = map.get(tab.id);
      if (entry) {
        entry.tab = tab;
        continue;
      }
      if (!sidecar) continue;
      const device = devices.find((d) => d.name === tab.device);
      if (device?.transport !== "simulated" || device.unavailable) continue;
      const session = new SimSession({ sidecar, device: tab.device, saveConfig: (n, c) => saveRef.current(n, c) });
      map.set(tab.id, { session, tab });
      added = true;
    }
    for (const [id, entry] of map) {
      if (tabs.some((t) => t.id === id)) continue;
      map.delete(id);
      onEndRef.current({ ...entry.session.dispose(), topologyPath: entry.tab.topologyPath });
    }
    if (added) rerender((n) => n + 1);
  }, [tabs, devices, sidecar]);

  // End every session when the dock or the window goes away, so each is
  // still recorded.
  useEffect(() => {
    const map = sessions.current;
    const endAll = () => {
      for (const { session, tab } of map.values()) {
        onEndRef.current({ ...session.dispose(), topologyPath: tab.topologyPath });
      }
      map.clear();
    };
    window.addEventListener("pagehide", endAll);
    return () => {
      window.removeEventListener("pagehide", endAll);
      endAll();
    };
  }, []);

  const pick = useCallback(
    (device: string) => {
      setPickerOpen(false);
      openDevice(device);
    },
    [openDevice],
  );

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const bottom = dockRef.current?.getBoundingClientRect().bottom ?? window.innerHeight;
    const max = Math.max(MIN_HEIGHT, (dockRef.current?.parentElement?.clientHeight ?? 600) - 120);
    const onMove = (ev: MouseEvent) => setHeight(Math.round(Math.max(MIN_HEIGHT, Math.min(max, bottom - ev.clientY))));
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.classList.remove("row-resizing");
    };
    document.body.classList.add("row-resizing");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const transportOf = (name: string) => devices.find((d) => d.name === name)?.transport;

  return (
    // Hidden rather than unmounted, so each session keeps its screen.
    <section
      ref={dockRef}
      className="terminal-dock"
      style={{ height, display: open ? undefined : "none" }}
      aria-label="Terminal"
    >
      <div className="terminal-resizer" onMouseDown={startResize} />
      <header className="terminal-dock-header">
        <div className="terminal-tabs" role="tablist">
          {tabs.map((t) => {
            const transport = transportOf(t.device);
            return (
              <div
                key={t.id}
                role="tab"
                aria-selected={t.id === activeId}
                className={`terminal-tab${t.id === activeId ? " active" : ""}`}
                onClick={() => activate(t.id)}
                onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
              >
                <span className="terminal-tab-name">{t.device}</span>
                {transport && <span className={`terminal-badge ${transport}`}>{TRANSPORT_LABEL[transport]}</span>}
                <button
                  className="terminal-tab-close"
                  title="Close session"
                  aria-label={`Close ${t.device} session`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(t.id);
                  }}
                >
                  <IconClose size={12} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="terminal-dock-actions">
          {tabs.length > 0 && (
            <button
              className="chat-icon-button"
              title="Open a terminal on another Device"
              aria-label="New terminal"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((v) => !v)}
            >
              <IconPlus />
            </button>
          )}
          <button className="chat-icon-button" title="Hide terminal" aria-label="Hide terminal" onClick={() => setOpen(false)}>
            <IconClose />
          </button>
        </div>
        {pickerOpen && tabs.length > 0 && (
          <div className="terminal-picker-popover" onMouseLeave={() => setPickerOpen(false)}>
            <DevicePicker devices={devices} onPick={pick} onDismiss={() => setPickerOpen(false)} />
          </div>
        )}
      </header>
      <div className="terminal-body">
        {tabs.length === 0 && <DevicePicker devices={devices} onPick={pick} />}
        {tabs.map((t) => {
          const session = sessions.current.get(t.id)?.session;
          if (session) {
            return (
              <TerminalView key={t.id} session={session} visible={open && t.id === activeId} onEnded={() => closeTab(t.id)} />
            );
          }
          if (t.id !== activeId) return null;
          const reason = devices.find((d) => d.name === t.device)?.unavailable;
          return (
            <div key={t.id} className="terminal-unavailable">
              {!sidecar ? "Waiting for the backend to start…" : (reason ?? `${t.device} is no longer on the Topology.`)}
            </div>
          );
        })}
      </div>
    </section>
  );
}
