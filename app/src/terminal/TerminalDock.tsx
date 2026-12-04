// The dock under the canvas that holds the user's Terminal sessions, one tab
// per Device (see docs/adr/0002-terminal-sessions.md).
import { useCallback, useEffect, useRef, useState } from "react";
import type { SidecarClient } from "../lib/sidecar";
import { useTerminalDock, type TerminalTab } from "../lib/terminalDock";
import { IconClose, IconPlus } from "../ui/icons";
import { useStoredState } from "../ui/useStoredState";
import { DevicePicker } from "./DevicePicker";
import { TRANSPORT_LABEL, type TerminalDevice } from "../lib/terminalDevices";
import { LiveSession, type TypedLogin } from "./liveSession";
import type { SessionEnd, TerminalSession } from "./session";
import { SessionOverlay, useLiveBusy, useLiveStatus } from "./SessionOverlay";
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
  /** Unlock the Vault; resolves true once it is open. */
  requestUnlock(context: string): Promise<boolean>;
  /** Save a login typed in the dock to the Vault and assign it to `device`. */
  saveLogin(device: string, login: TypedLogin & { saveAs: string }): void;
  /** Start a stopped GNS3 node. */
  startGns3Node(nodeId: string): void;
}

type Ports = Pick<Props, "saveSimConfig" | "onSessionEnd" | "saveLogin">;

function createSession(device: TerminalDevice, sidecar: SidecarClient, ports: { current: Ports }): TerminalSession {
  if (device.transport === "simulated") {
    return new SimSession({ sidecar, device: device.name, saveConfig: (n, c) => ports.current.saveSimConfig(n, c) });
  }
  return new LiveSession({
    url: sidecar.terminalSocketUrl,
    token: sidecar.authToken,
    device: device.name,
    saveLogin: (n, login) => ports.current.saveLogin(n, login),
  });
}

const MIN_HEIGHT = 120;

export function TerminalDock({ sidecar, devices, requestUnlock, startGns3Node, ...rest }: Props) {
  const { open, tabs, activeId, openDevice, activate, closeTab, setOpen } = useTerminalDock();
  const [height, setHeight] = useStoredState("terminalHeight", 260);
  const [pickerOpen, setPickerOpen] = useState(false);
  const sessions = useRef(new Map<string, { session: TerminalSession; tab: TerminalTab }>());
  const dockRef = useRef<HTMLElement>(null);
  const [, rerender] = useState(0);
  const ports = useRef<Ports>(rest);
  useEffect(() => {
    ports.current = rest;
  });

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
      if (!device || device.unavailable) continue;
      map.set(tab.id, { session: createSession(device, sidecar, ports), tab });
      added = true;
    }
    for (const [id, entry] of map) {
      if (tabs.some((t) => t.id === id)) continue;
      map.delete(id);
      ports.current.onSessionEnd({ ...entry.session.dispose(), topologyPath: entry.tab.topologyPath });
    }
    if (added) rerender((n) => n + 1);
  }, [tabs, devices, sidecar]);

  // End every session when the dock or the window goes away, so each is
  // still recorded.
  useEffect(() => {
    const map = sessions.current;
    const endAll = () => {
      for (const { session, tab } of map.values()) {
        ports.current.onSessionEnd({ ...session.dispose(), topologyPath: tab.topologyPath });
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
    const dock = dockRef.current;
    const bottom = dock?.getBoundingClientRect().bottom ?? window.innerHeight;
    const max = Math.max(MIN_HEIGHT, (dock?.parentElement?.clientHeight ?? 600) - 120);
    let latest = height;
    let rafId: number | null = null;
    const onMove = (ev: MouseEvent) => {
      latest = Math.round(Math.max(MIN_HEIGHT, Math.min(max, bottom - ev.clientY)));
      if (rafId === null && dock) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          dock.style.height = `${latest}px`;
        });
      }
    };
    const onUp = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.classList.remove("row-resizing");
      setHeight(latest);
    };
    document.body.classList.add("row-resizing");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const transportOf = (name: string) => devices.find((d) => d.name === name)?.transport;
  const active = activeId ? sessions.current.get(activeId)?.session : undefined;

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
          {active instanceof LiveSession && <ConsoleActions session={active} />}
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
            <DevicePicker devices={devices} onPick={pick} onStart={startGns3Node} onDismiss={() => setPickerOpen(false)} />
          </div>
        )}
      </header>
      <div className="terminal-body">
        {tabs.length === 0 && <DevicePicker devices={devices} onPick={pick} onStart={startGns3Node} />}
        {tabs.map((t) => {
          const session = sessions.current.get(t.id)?.session;
          if (session) {
            const visible = open && t.id === activeId;
            return (
              <div key={t.id} className="terminal-pane" style={{ display: visible ? undefined : "none" }}>
                {session instanceof LiveSession && <BusyBanner session={session} />}
                <TerminalView session={session} visible={visible} onEnded={() => closeTab(t.id)} />
                {session instanceof LiveSession && <SessionOverlay session={session} requestUnlock={requestUnlock} />}
              </div>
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

/** On a console: type the Device's credential at its login prompt. */
function ConsoleActions({ session }: { session: LiveSession }) {
  const status = useLiveStatus(session);
  if (status.kind !== "connected" || status.transport !== "console") return null;
  return (
    <button
      className="terminal-text-btn"
      title="Type this Device's credential from the Vault at its login prompt"
      onClick={() => session.sendCredential()}
    >
      Send credential
    </button>
  );
}

/** A console is one shared line: while an Operation uses it, typing waits. */
function BusyBanner({ session }: { session: LiveSession }) {
  const busy = useLiveBusy(session);
  if (!busy) return null;
  return (
    <div className="terminal-busy" role="status">
      An Operation is running commands on this console. Typing is paused until it finishes.
    </div>
  );
}
