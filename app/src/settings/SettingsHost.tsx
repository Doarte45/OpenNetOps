// Mounted once by App: opens Settings on Ctrl/Cmd+, and, on a first run
// where no harness can run a thread, opens it by itself once. The dialog's
// code loads only when it opens.

import { lazy, Suspense, useEffect } from "react";
import type { ChatSession } from "../agent/chatSessionStore";
import { useCliStatus } from "../agent/cliStatusStore";
import { openSettings, useSettingsDialog } from "../lib/settingsDialog";
import { CLI_HARNESSES } from "../types/harness";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { noneReady, useReadiness } from "./readiness";
import "./settings.css";

const SettingsModal = lazy(() => import("./SettingsModal").then((m) => ({ default: m.SettingsModal })));

/** Set once Settings has opened by itself, so it never does again. */
const FIRST_RUN_KEY = "opennetops.settingsFirstRunShown";

function firstRunShown(): boolean {
  try {
    return localStorage.getItem(FIRST_RUN_KEY) === "1";
  } catch {
    return true;
  }
}

function markFirstRunShown(): void {
  try {
    localStorage.setItem(FIRST_RUN_KEY, "1");
  } catch {
    // Storage blocked: Settings may open by itself again; harmless.
  }
}

export function SettingsHost({ onOpenThread }: { onOpenThread(session: ChatSession): void }) {
  const open = useSettingsDialog((s) => s.open);
  const readiness = useReadiness();
  const blocked = noneReady(readiness);

  // Find every CLI at startup: the gear's dot and the first run need to know.
  useEffect(() => {
    for (const h of CLI_HARNESSES) void useCliStatus.getState().refresh(h);
  }, []);

  useEffect(() => {
    if (!blocked || firstRunShown()) return;
    markFirstRunShown();
    openSettings({ section: "agents" });
  }, [blocked]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === ",") {
        e.preventDefault();
        openSettings();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!open) return null;
  return (
    <ErrorBoundary name="Settings">
      <Suspense fallback={null}>
        <SettingsModal onOpenThread={onOpenThread} />
      </Suspense>
    </ErrorBoundary>
  );
}
