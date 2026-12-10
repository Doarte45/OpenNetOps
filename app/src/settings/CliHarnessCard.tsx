// One CLI harness's card in Settings → Agents: its install (found, missing,
// broken or outdated), its login (checked on request) and its last error.

import { create } from "zustand";
import { useChatSessions, type ChatSession } from "../agent/chatSessionStore";
import { useCliStatus } from "../agent/cliStatusStore";
import { useHarnessErrors } from "../agent/harnessErrorStore";
import { HARNESSES } from "../agent/harnessRegistry";
import { HarnessMark } from "../agent/HarnessMark";
import type { CliSource, CliStatus, HarnessAuth } from "../types/api";
import type { CliHarness } from "../types/harness";
import { notify } from "../ui/notify";

/** Login checks: kept while the app runs, so a result stays on its card
 *  after Settings closes, until the next check. */
const useAuthChecks = create<{
  result: Partial<Record<CliHarness, HarnessAuth>>;
  checking: Partial<Record<CliHarness, boolean>>;
  check(h: CliHarness): Promise<void>;
}>((set, get) => ({
  result: {},
  checking: {},
  async check(h) {
    if (get().checking[h]) return;
    set((s) => ({ checking: { ...s.checking, [h]: true } }));
    let result: HarnessAuth;
    try {
      result = await window.api.harness.auth(h);
    } catch (e) {
      result = { state: "error", detail: e instanceof Error ? e.message : String(e) };
    }
    set((s) => ({ result: { ...s.result, [h]: result }, checking: { ...s.checking, [h]: false } }));
  },
}));

const SOURCE_LABEL: Record<CliSource, string> = {
  configured: "picked by you",
  path: "found on PATH",
  default: "found in the installer's default location",
};

type Badge = { label: string; tone: "ok" | "warn" | "err" | "muted" };

function badge(status: CliStatus | null, checking: boolean): Badge {
  if (!status || (checking && status.state !== "ok")) return { label: "Checking…", tone: "muted" };
  if (status.state === "missing") return { label: "Not found", tone: "err" };
  if (status.state === "invalid") return { label: "Error", tone: "err" };
  return status.outdated ? { label: "Outdated", tone: "warn" } : { label: "Ready", tone: "ok" };
}

export function StatusBadge({ label, tone }: Badge) {
  return <span className={`settings-badge ${tone}`}>{label}</span>;
}

export function CliHarnessCard({
  harness,
  onOpenThread,
}: {
  harness: CliHarness;
  onOpenThread(session: ChatSession): void;
}) {
  const status = useCliStatus((s) => s.status[harness]);
  const checking = useCliStatus((s) => s.checking[harness]);
  const store = useCliStatus.getState();
  const info = HARNESSES[harness];
  const b = badge(status, checking);

  return (
    <section className="settings-card" id={`settings-harness-${harness}`}>
      <div className="settings-card-head">
        <HarnessMark harness={harness} labelled={false} />
        <span className="settings-card-title">{info.label}</span>
        <StatusBadge {...b} />
      </div>

      {status?.state === "ok" && (
        <dl className="settings-facts">
          <dt>Path</dt>
          <dd>
            <code title={status.path}>{status.path}</code>
            <span className="settings-muted"> · {SOURCE_LABEL[status.source]}</span>
          </dd>
          <dt>Version</dt>
          <dd>
            {status.version}
            <span className="settings-muted"> · tested with {status.tested}</span>
          </dd>
        </dl>
      )}
      {status?.state === "ok" && status.outdated && (
        <p className="settings-note warn">
          {info.cli.versionCheck === "exact"
            ? `OpenNetOps' isolation for ${info.cli.name} was checked on ${status.tested} only. If anything looks off, use that version.`
            : `Older than the tested version. If something fails, update it with \`${info.cli.update}\`.`}
        </p>
      )}
      {status?.state === "invalid" && (
        <>
          <dl className="settings-facts">
            <dt>Path</dt>
            <dd>
              <code title={status.path}>{status.path}</code>
              <span className="settings-muted"> · {SOURCE_LABEL[status.source]}</span>
            </dd>
          </dl>
          <p className="settings-note err">{status.error}</p>
        </>
      )}
      {status?.state === "missing" && (
        <div className="settings-note">
          {info.cli.threads} use your own install and sign-in. Install {info.cli.name} (
          <a href={info.cli.setupUrl} target="_blank" rel="noreferrer">
            setup guide
          </a>
          ), run <code>{info.cli.signIn}</code> once to sign in, then Re-check.
          <details className="settings-searched">
            <summary>Searched {status.searched.length} locations</summary>
            <ul>
              {status.searched.map((p) => (
                <li key={p}>
                  <code>{p}</code>
                </li>
              ))}
            </ul>
          </details>
          {info.cli.vendorNote && <div className="settings-muted">{info.cli.vendorNote}</div>}
        </div>
      )}

      <div className="settings-actions">
        <button className="reject" onClick={() => void store.refresh(harness)} disabled={checking}>
          {checking ? "Checking…" : "Re-check"}
        </button>
        <button className="reject" onClick={() => void store.locate(harness)} disabled={checking}>
          Locate…
        </button>
        {status && status.state !== "missing" && status.source === "configured" && (
          <button className="reject" onClick={() => void store.useAutoDetect(harness)} disabled={checking}>
            Use auto-detect
          </button>
        )}
      </div>

      {status?.state === "ok" && <LoginRow harness={harness} />}
      <LastError harness={harness} onOpenThread={onOpenThread} />
    </section>
  );
}

function LoginRow({ harness }: { harness: CliHarness }) {
  const result = useAuthChecks((s) => s.result[harness]);
  const checking = useAuthChecks((s) => !!s.checking[harness]);
  const check = useAuthChecks((s) => s.check);
  const agy = harness === "antigravity";
  const label = agy ? (checking ? "Signing in…" : "Sign in") : checking ? "Testing…" : "Test connection";
  return (
    <div className="settings-login">
      <div className="settings-login-row">
        <span className="settings-field-label">Login</span>
        {result && !checking ? (
          <StatusBadge
            label={result.state === "signedIn" ? "Signed in" : result.state === "signedOut" ? "Not signed in" : "Failed"}
            tone={result.state === "signedIn" ? "ok" : "err"}
          />
        ) : (
          <span className="settings-muted">{checking ? "" : "Not checked yet"}</span>
        )}
        <button className="reject settings-login-btn" onClick={() => void check(harness)} disabled={checking}>
          {label}
        </button>
      </div>
      {result && !checking && <div className={`settings-login-detail ${result.state}`}>{result.detail}</div>}
      {agy && (
        <div className="settings-muted">
          OpenNetOps runs Antigravity in its own profile. Signing in reuses your Antigravity login, or opens Google
          sign-in in your browser once.
        </div>
      )}
    </div>
  );
}

function LastError({ harness, onOpenThread }: { harness: CliHarness; onOpenThread(session: ChatSession): void }) {
  const error = useHarnessErrors((s) => s.last[harness]);
  const thread = useChatSessions((s) => (error ? s.sessions.find((x) => x.id === error.threadId) : undefined));
  if (!error) return null;
  const copy = () =>
    void navigator.clipboard.writeText(error.message).then(
      () => notify("Error copied."),
      () => notify("Couldn't copy the error.", "error"),
    );
  return (
    <div className="settings-last-error">
      <div className="settings-last-error-head">
        <span className="settings-field-label">Last error</span>
        <span className="settings-muted">
          {new Date(error.at).toLocaleTimeString()}
          {" in "}
          {thread ? (
            <button className="settings-link" onClick={() => onOpenThread(thread)}>
              {thread.title}
            </button>
          ) : (
            "a thread that's gone"
          )}
        </span>
      </div>
      <pre className="settings-last-error-msg">{error.message}</pre>
      <div className="settings-actions">
        <button className="reject" onClick={copy}>
          Copy
        </button>
        <button className="reject" onClick={() => void window.api.openLogsFolder()}>
          Open logs folder
        </button>
      </div>
    </div>
  );
}
