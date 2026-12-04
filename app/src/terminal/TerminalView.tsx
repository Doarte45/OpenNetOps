// One Terminal session's screen: an xterm.js terminal wired to a session.
// Stays mounted while its tab is hidden so the session keeps its scrollback.
import { memo, useEffect, useRef } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useTheme } from "../theme/theme";
import type { Theme } from "../types/theme";
import type { TerminalSession } from "./session";

interface Props {
  session: TerminalSession;
  visible: boolean;
  /** The session ended on its own (`exit`). */
  onEnded(): void;
}

/** xterm draws on a canvas, so it takes colours as values. The backgrounds
 *  are --terminal-bg in theme/dark.css and light.css. Dark uses xterm's own
 *  ANSI colours; light needs darker ones to read on a light background (bright
 *  white, which devices use for emphasis, becomes near-black). */
const THEMES: Record<Theme, ITheme> = {
  dark: {
    background: "#0b0b0d",
    foreground: "#ececef",
    cursor: "#ececef",
    selectionBackground: "rgba(90, 99, 230, 0.35)",
  },
  light: {
    background: "#f5f5f7",
    foreground: "#1c1c21",
    cursor: "#1c1c21",
    selectionBackground: "rgba(90, 99, 230, 0.18)",
    black: "#1c1c21",
    red: "#c8333c",
    green: "#1e8a4c",
    yellow: "#946000",
    blue: "#4049c4",
    magenta: "#9b3fb5",
    cyan: "#0e7c86",
    white: "#6b6b75",
    brightBlack: "#55555f",
    brightRed: "#b02a33",
    brightGreen: "#187040",
    brightYellow: "#7a5200",
    brightBlue: "#5a63e6",
    brightMagenta: "#8236a0",
    brightCyan: "#0b6a73",
    brightWhite: "#1c1c21",
  },
};

export const TerminalView = memo(function TerminalView({ session, visible, onEnded }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const theme = useTheme();
  const themeRef = useRef(theme);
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
      theme: THEMES[themeRef.current],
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
    let fitTimer: ReturnType<typeof setTimeout> | null = null;
    const resize = new ResizeObserver(() => {
      if (el.offsetParent === null) return;
      if (fitTimer !== null) clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        fitTimer = null;
        if (el.offsetParent !== null) fit.fit();
      }, 40);
    });
    resize.observe(el);
    return () => {
      if (fitTimer !== null) clearTimeout(fitTimer);
      resize.disconnect();
      data.dispose();
      sized.dispose();
      term.dispose();
      termRef.current = null;
    };
  }, [session]);

  // Follow the app's theme while the session is open.
  useEffect(() => {
    themeRef.current = theme;
    if (termRef.current) termRef.current.options.theme = THEMES[theme];
  }, [theme]);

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
});
