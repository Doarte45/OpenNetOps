import { useEffect, useMemo, useState } from "react";
import type {
  CredentialMeta,
  CredentialUpdatePatch,
  SidecarClient,
} from "../lib/sidecar";
import { useTopology } from "../editor/topologyStore";

interface Props {
  sidecar: SidecarClient;
  initialRefs: string[];
  onRefsChanged(refs: string[]): void;
  onClose(): void;
}

type FormMode =
  | { kind: "closed" }
  | { kind: "create" }
  | { kind: "edit"; ref: string; meta: CredentialMeta };

type TestState =
  | { kind: "idle" }
  | { kind: "picking"; ref: string }
  | { kind: "running"; ref: string; device: string }
  | { kind: "result"; ref: string; device: string; ok: boolean; error: string | null };

export function CredentialManagerModal({
  sidecar,
  initialRefs,
  onRefsChanged,
  onClose,
}: Props) {
  const [refs, setRefs] = useState<CredentialMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormMode>({ kind: "closed" });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [test, setTest] = useState<TestState>({ kind: "idle" });

  // Snapshot nodes once for the "Used by" line and test-device picker; the modal
  // is short-lived so we don't subscribe to live updates.
  const nodes = useTopology((s) => s.nodes);

  const usageByRef = useMemo(() => {
    const map = new Map<string, { name: string; vendor: string }[]>();
    for (const n of nodes) {
      const ref = n.netops?.credential_ref;
      if (!ref) continue;
      const arr = map.get(ref) ?? [];
      arr.push({ name: n.name, vendor: n.netops?.vendor ?? "" });
      map.set(ref, arr);
    }
    return map;
  }, [nodes]);

  useEffect(() => {
    void refresh();
  }, []);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await sidecar.listCreds();
      applyRefs(res.refs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // Fall back to the unlock-time list so users see something.
      applyRefs(initialRefs.map((ref) => ({ ref, username: "", has_enable_password: false })));
    } finally {
      setLoading(false);
    }
  }

  function applyRefs(next: CredentialMeta[]) {
    setRefs(next);
    onRefsChanged(next.map((r) => r.ref));
  }

  async function doDelete(ref: string) {
    setError(null);
    try {
      const res = await sidecar.deleteCred(ref);
      applyRefs(res.refs);
      setConfirmDelete(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: 560 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Credentials</h2>
          <button className="reject" onClick={onClose}>Close</button>
        </div>
        <p style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>
          Credentials are stored encrypted in your unlocked credential file. The
          sidecar uses them to SSH into real devices; passwords never leave the
          sidecar.
        </p>

        {error && <div className="err">{error}</div>}

        {loading ? (
          <div style={{ padding: 16, opacity: 0.7, fontSize: 13 }}>Loading…</div>
        ) : (
          <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
            {refs.length === 0 && form.kind !== "create" && (
              <div style={{ padding: 16, opacity: 0.7, fontSize: 13, textAlign: "center" }}>
                No credentials yet. Click <strong>Add credential</strong> to create one.
              </div>
            )}
            {refs.map((meta) => {
              const usage = usageByRef.get(meta.ref) ?? [];
              const realUsage = usage.filter((d) => d.vendor && d.vendor !== "fake");
              const isEditing = form.kind === "edit" && form.ref === meta.ref;
              return (
                <div
                  key={meta.ref}
                  style={{
                    border: "1px solid var(--border-2)",
                    borderRadius: "var(--radius)",
                    padding: 10,
                    background: "var(--surface-2)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                    <div>
                      <strong>{meta.ref}</strong>
                      <span style={{ marginLeft: 8, opacity: 0.7, fontSize: 12 }}>
                        {meta.username || "(unknown user)"}
                        {meta.has_enable_password && " · enable pw"}
                      </span>
                    </div>
                    {!isEditing && (
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          className="reject"
                          style={{ padding: "4px 10px", fontSize: 12 }}
                          disabled={realUsage.length === 0}
                          title={
                            realUsage.length === 0
                              ? "Assign this credential to a real device to test it."
                              : "Probe SSH against a device that uses this credential."
                          }
                          onClick={() => setTest({ kind: "picking", ref: meta.ref })}
                        >
                          Test
                        </button>
                        <button
                          className="reject"
                          style={{ padding: "4px 10px", fontSize: 12 }}
                          onClick={() => setForm({ kind: "edit", ref: meta.ref, meta })}
                        >
                          Edit
                        </button>
                        <button
                          className="reject"
                          style={{ padding: "4px 10px", fontSize: 12 }}
                          onClick={() => setConfirmDelete(meta.ref)}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                  <div style={{ marginTop: 4, fontSize: 11, opacity: 0.65 }}>
                    Used by: {usage.length === 0 ? "(none)" : usage.map((d) => d.name).join(", ")}
                  </div>

                  {confirmDelete === meta.ref && (
                    <div style={{ marginTop: 8, fontSize: 12, display: "flex", gap: 8, alignItems: "center" }}>
                      <span>Delete <strong>{meta.ref}</strong>?</span>
                      <button
                        className="approve"
                        style={{ padding: "4px 10px", fontSize: 12 }}
                        onClick={() => void doDelete(meta.ref)}
                      >
                        Confirm
                      </button>
                      <button
                        className="reject"
                        style={{ padding: "4px 10px", fontSize: 12 }}
                        onClick={() => setConfirmDelete(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {test.kind !== "idle" && "ref" in test && test.ref === meta.ref && (
                    <TestPanel
                      test={test}
                      devices={realUsage.map((d) => d.name)}
                      onPick={async (device) => {
                        setTest({ kind: "running", ref: meta.ref, device });
                        try {
                          const res = await sidecar.testConnection(device);
                          setTest({
                            kind: "result",
                            ref: meta.ref,
                            device,
                            ok: res.ok,
                            error: res.error,
                          });
                        } catch (e) {
                          setTest({
                            kind: "result",
                            ref: meta.ref,
                            device,
                            ok: false,
                            error: e instanceof Error ? e.message : String(e),
                          });
                        }
                      }}
                      onClose={() => setTest({ kind: "idle" })}
                    />
                  )}

                  {isEditing && (
                    <CredentialForm
                      mode="edit"
                      initial={{ ref: meta.ref, username: meta.username, hasEnable: meta.has_enable_password }}
                      onCancel={() => setForm({ kind: "closed" })}
                      onSubmit={async (values) => {
                        const patch: CredentialUpdatePatch = {};
                        if (values.username !== meta.username) patch.username = values.username;
                        if (values.password) patch.password = values.password;
                        if (values.clearEnable) patch.clear_enable_password = true;
                        else if (values.enablePassword) patch.enable_password = values.enablePassword;
                        const res = await sidecar.updateCred(meta.ref, patch);
                        applyRefs(res.refs);
                        setForm({ kind: "closed" });
                      }}
                    />
                  )}
                </div>
              );
            })}

            {form.kind === "create" && (
              <div
                style={{
                  border: "1px solid var(--border-2)",
                  borderRadius: "var(--radius)",
                  padding: 10,
                  background: "var(--surface-2)",
                }}
              >
                <CredentialForm
                  mode="create"
                  onCancel={() => setForm({ kind: "closed" })}
                  onSubmit={async (values) => {
                    const res = await sidecar.createCred(
                      values.ref,
                      values.username,
                      values.password,
                      values.enablePassword || undefined,
                    );
                    applyRefs(res.refs);
                    setForm({ kind: "closed" });
                  }}
                />
              </div>
            )}
          </div>
        )}

        <div className="actions">
          {form.kind === "closed" && !loading && (
            <button className="approve" onClick={() => setForm({ kind: "create" })}>
              + Add credential
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface FormValues {
  ref: string;
  username: string;
  password: string;
  enablePassword: string;
  clearEnable: boolean;
}

function CredentialForm({
  mode,
  initial,
  onSubmit,
  onCancel,
}: {
  mode: "create" | "edit";
  initial?: { ref: string; username: string; hasEnable: boolean };
  onSubmit(values: FormValues): Promise<void>;
  onCancel(): void;
}) {
  const [ref, setRef] = useState(initial?.ref ?? "");
  const [username, setUsername] = useState(initial?.username ?? "");
  const [password, setPassword] = useState("");
  const [enablePassword, setEnablePassword] = useState("");
  const [clearEnable, setClearEnable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const isCreate = mode === "create";
  const canSubmit =
    isCreate
      ? // Password may be empty: some lab images (e.g. Arista vEOS admin) have none.
        ref.trim() && username.trim()
      : username.trim() || password || enablePassword || clearEnable;

  async function submit() {
    if (busy || !canSubmit) return;
    setBusy(true);
    setErr(null);
    try {
      await onSubmit({ ref: ref.trim(), username: username.trim(), password, enablePassword, clearEnable });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: 4 }}>
      <label style={{ fontSize: 12, opacity: 0.8 }}>Reference name</label>
      <input
        value={ref}
        onChange={(e) => setRef(e.target.value)}
        disabled={!isCreate}
        placeholder="lab-default"
      />
      <label style={{ fontSize: 12, opacity: 0.8, marginTop: 8, display: "block" }}>Username</label>
      <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="admin" />
      <label style={{ fontSize: 12, opacity: 0.8, marginTop: 8, display: "block" }}>
        Password {isCreate ? "(may be empty)" : "(leave blank to keep current)"}
      </label>
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={isCreate ? "" : "•••••••• (unchanged)"}
      />
      <label style={{ fontSize: 12, opacity: 0.8, marginTop: 8, display: "block" }}>
        Enable password (optional)
      </label>
      <input
        type="password"
        value={enablePassword}
        onChange={(e) => setEnablePassword(e.target.value)}
        disabled={clearEnable}
      />
      {!isCreate && initial?.hasEnable && (
        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={clearEnable}
            onChange={(e) => setClearEnable(e.target.checked)}
            style={{ width: "auto" }}
          />
          Clear stored enable password
        </label>
      )}
      {err && <div className="err">{err}</div>}
      <div className="actions" style={{ marginTop: 12 }}>
        <button className="reject" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="approve" onClick={() => void submit()} disabled={busy || !canSubmit}>
          {busy ? "Saving…" : isCreate ? "Create" : "Save"}
        </button>
      </div>
    </div>
  );
}

function TestPanel({
  test,
  devices,
  onPick,
  onClose,
}: {
  test: TestState;
  devices: string[];
  onPick(device: string): void;
  onClose(): void;
}) {
  if (test.kind === "idle") return null;
  return (
    <div
      style={{
        marginTop: 8,
        padding: 8,
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        fontSize: 12,
      }}
    >
      {test.kind === "picking" && (
        <>
          <div style={{ marginBottom: 6 }}>Test against which device?</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {devices.map((d) => (
              <button
                key={d}
                className="reject"
                style={{ padding: "3px 9px", fontSize: 12 }}
                onClick={() => onPick(d)}
              >
                {d}
              </button>
            ))}
            <button
              className="reject"
              style={{ padding: "3px 9px", fontSize: 12 }}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </>
      )}
      {test.kind === "running" && <div>Testing against {test.device}…</div>}
      {test.kind === "result" && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
          <div>
            <strong style={{ color: test.ok ? "var(--ok)" : "var(--err)" }}>
              {test.ok ? "OK" : "Failed"}
            </strong>
            <span style={{ marginLeft: 6 }}>against {test.device}</span>
            {!test.ok && test.error && (
              <div style={{ marginTop: 4, opacity: 0.8 }}>{test.error}</div>
            )}
          </div>
          <button
            className="reject"
            style={{ padding: "3px 9px", fontSize: 12 }}
            onClick={onClose}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
