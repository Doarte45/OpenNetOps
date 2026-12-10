// Settings → Vault, Appearance and About.

import { useEffect, useState } from "react";
import { useCredentialRefs } from "../editor/credentialRefsStore";
import { setThemePreference, useThemePreference } from "../theme/theme";
import type { ThemePreference } from "../types/theme";
import { useStoredState } from "../ui/useStoredState";
import { StatusBadge } from "./CliHarnessCard";

const REPO_URL = "https://github.com/Doarte45/OpenNetOps";

export function VaultSection({ onOpenVault }: { onOpenVault(): void }) {
  const known = useCredentialRefs((s) => s.known);
  const [path, setPath] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    void window.api.rememberedCredPath().then(setPath, () => setPath(null));
  }, []);
  const unlocked = known !== null;
  return (
    <div className="settings-section">
      <p className="settings-muted">
        The Vault keeps device credentials encrypted with your password. It must be unlocked before an Operation can
        reach a Device that isn't simulated. To use another Vault file, pick it when you unlock.
      </p>
      <section className="settings-card">
        <div className="settings-card-head">
          <span className="settings-card-title">Vault</span>
          <StatusBadge label={unlocked ? "Unlocked" : "Locked"} tone={unlocked ? "ok" : "muted"} />
        </div>
        <dl className="settings-facts">
          <dt>File</dt>
          <dd>
            {path ? <code>{path}</code> : <span className="settings-muted">{path === null ? "none yet" : "…"}</span>}
          </dd>
          {unlocked && (
            <>
              <dt>Credentials</dt>
              <dd>{known.length}</dd>
            </>
          )}
        </dl>
        <div className="settings-actions">
          <button className="reject" onClick={onOpenVault}>
            {unlocked ? "Manage credentials…" : "Unlock…"}
          </button>
        </div>
      </section>
    </div>
  );
}

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function AppearanceSection() {
  const theme = useThemePreference();
  const [labels, setLabels] = useStoredState("showInterfaceLabels", true);
  return (
    <div className="settings-section">
      <section className="settings-row">
        <div>
          <div className="settings-row-title">Theme</div>
          <div className="settings-muted">System follows your OS's light or dark setting.</div>
        </div>
        <div className="settings-segmented" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => (
            <button
              key={t.value}
              role="radio"
              aria-checked={theme === t.value}
              className={theme === t.value ? "active" : ""}
              onClick={() => setThemePreference(t.value)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </section>
      <section className="settings-row">
        <div>
          <div className="settings-row-title">Interface labels</div>
          <div className="settings-muted">Show interface names at each end of a Link on the canvas.</div>
        </div>
        <label className="settings-check">
          <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} />
          Show
        </label>
      </section>
    </div>
  );
}

export function AboutSection() {
  const [info, setInfo] = useState<{ version: string; logsDir: string; dataDir: string } | null>(null);
  useEffect(() => {
    void window.api.appInfo().then(setInfo, () => {});
  }, []);
  return (
    <div className="settings-section">
      <section className="settings-card">
        <div className="settings-card-head">
          <span className="settings-card-title">OpenNetOps</span>
          {info && <span className="settings-muted">v{info.version}</span>}
        </div>
        <dl className="settings-facts">
          <dt>Data</dt>
          <dd>{info ? <code>{info.dataDir}</code> : "…"}</dd>
          <dt>Logs</dt>
          <dd>{info ? <code>{info.logsDir}</code> : "…"}</dd>
        </dl>
        <div className="settings-actions">
          <button className="reject" onClick={() => void window.api.openDataFolder()}>
            Open data folder
          </button>
          <button className="reject" onClick={() => void window.api.openLogsFolder()}>
            Open logs folder
          </button>
        </div>
        <p className="settings-muted">
          Open source under the MIT license.{" "}
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            Source code
          </a>
          {" · "}
          <a href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">
            License
          </a>
          {" · "}
          <a href={`${REPO_URL}/blob/main/THIRD_PARTY_NOTICES.md`} target="_blank" rel="noreferrer">
            Third-party notices
          </a>
        </p>
      </section>
    </div>
  );
}
