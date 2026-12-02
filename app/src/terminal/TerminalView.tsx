// One Terminal session's screen: an xterm.js terminal wired to a session.
// Stays mounted while its tab is hidden so the session keeps its scrollback.
import { useEffect, useRef } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { TerminalSession } from "./session";

interface Props {
  session: TerminalSession;
  visible: boolean;
  /** The session ended on its own (`exit`). */
  onEnded(): void;
}

/** The terminal stays dark in both themes, like the chat's command output
 *  (app.css .terminal), so it has a fixed palette. */
const THEME: ITheme = {
  background: "#0b0b0d",
  foreground: "#ececef",
  cursor: "#ececef",
  selectionBackground: "rgba(90, 99, 230, 0.35)",
};

export function TerminalView({ session, visible, onEnded }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const onEndedRef = useRef(onEnded);
  useEffect(() => {
    onEndedRef.current = onEnded;
  }, [onEnded]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: getComputedStyle(el).getPropertyValue("--font-mono").trim() || "monospace",
      fontSize: 12.5,
      cursorBlink: true,
      scrollback: 5000,
      theme: THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;
    const data = term.onData((d) => session.input(d));
    const sized = term.onResize(({ cols, rows }) => session.resize?.(cols, rows));
    if (el.offsetParent !== null) fit.fit();
    session.resize?.(term.cols, term.rows);
    session.start({ write: (t) => term.write(t), ended: () => onEndedRef.current() });
    const resize = new ResizeObserver(() => {
      if (el.offsetParent !== null) fit.fit();
    });
    resize.observe(el);
    return () => {
      resize.disconnect();
      data.dispose();
      sized.dispose();
      term.dispose();
      termRef.current = null;
    };
  }, [session]);

  useEffect(() => {
    if (!visible) return;
    fitRef.current?.fit();
    termRef.current?.focus();
  }, [visible]);

  // The padding sits outside the element xterm fits to, so no row is cut off.
  return (
    <div className="terminal-view">
      <div ref={hostRef} className="terminal-host" />
    </div>
  );
}
