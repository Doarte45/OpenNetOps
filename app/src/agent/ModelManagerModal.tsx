import { useState } from "react";
import { PREMADE_MODELS, type ModelOption } from "./models";
import { useModels } from "./modelStore";

type SubmitValues = { id: string; name: string; reasoning: boolean };

interface Props {
  onClose(): void;
}

type FormMode =
  | { kind: "closed" }
  | { kind: "create" }
  | { kind: "edit"; model: ModelOption };

/** Add / edit / delete custom models. Premade models are listed read-only.
 *  Mirrors the structure of CredentialManagerModal. */
export function ModelManagerModal({ onClose }: Props) {
  const customModels = useModels((s) => s.customModels);
  const selectedModelId = useModels((s) => s.selectedModelId);
  const addCustom = useModels((s) => s.addCustom);
  const removeCustom = useModels((s) => s.removeCustom);
  const setSelected = useModels((s) => s.setSelected);

  const [form, setForm] = useState<FormMode>({ kind: "closed" });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: 560 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Models</h2>
          <button className="reject" onClick={onClose}>Close</button>
        </div>
        <p style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>
          Pick from the premade list or add any model id available on your
          OpenRouter account (e.g. <code>anthropic/claude-opus-4.8</code>). The
          selected model is used for all chats.
        </p>

        <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 12 }}>
          <ApiKeySection />

          <section>
            <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 6 }}>Premade</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {PREMADE_MODELS.map((m) => (
                <ModelRow
                  key={m.id}
                  model={m}
                  active={m.id === selectedModelId}
                  onUse={() => setSelected(m.id)}
                />
              ))}
            </div>
          </section>

          <section>
            <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 6 }}>Custom</div>
            {customModels.length === 0 && form.kind !== "create" && (
              <div style={{ padding: 12, opacity: 0.7, fontSize: 13, textAlign: "center" }}>
                No custom models yet. Click <strong>Add model</strong> to add one.
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {customModels.map((m) => {
                const isEditing = form.kind === "edit" && form.model.id === m.id;
                return (
                  <div key={m.id}>
                    <ModelRow
                      model={m}
                      active={m.id === selectedModelId}
                      onUse={() => setSelected(m.id)}
                      onEdit={() => setForm({ kind: "edit", model: m })}
                      onDelete={() => setConfirmDelete(m.id)}
                    />
                    {confirmDelete === m.id && (
                      <div style={{ marginTop: 6, fontSize: 12, display: "flex", gap: 8, alignItems: "center" }}>
                        <span>Delete <strong>{m.name}</strong>?</span>
                        <button
                          className="approve"
                          style={{ padding: "4px 10px", fontSize: 12 }}
                          onClick={() => {
                            removeCustom(m.id);
                            setConfirmDelete(null);
                          }}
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
                    {isEditing && (
                      <div style={{ marginTop: 6 }}>
                        <ModelForm
                          initial={form.model}
                          onCancel={() => setForm({ kind: "closed" })}
                          onSubmit={(values) => {
                            addCustom(values);
                            setForm({ kind: "closed" });
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {form.kind === "create" && (
              <div style={{ marginTop: 8 }}>
                <ModelForm
                  onCancel={() => setForm({ kind: "closed" })}
                  onSubmit={(values) => {
                    addCustom(values);
                    setForm({ kind: "closed" });
                  }}
                />
              </div>
            )}
          </section>
        </div>

        <div className="actions">
          {form.kind === "closed" && (
            <button className="approve" onClick={() => setForm({ kind: "create" })}>
              + Add model
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ApiKeySection() {
  const hasApiKey = useModels((s) => s.hasApiKey);
  const setApiKey = useModels((s) => s.setApiKey);
  const clearApiKey = useModels((s) => s.clearApiKey);

  // `editing` is true when the input is shown: always when no key is set, or
  // when the user clicks Replace on a configured key.
  const [editing, setEditing] = useState(!hasApiKey);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const trimmed = value.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await setApiKey(trimmed);
      setValue("");
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save key");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await clearApiKey();
      setValue("");
      setEditing(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to remove key");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 6 }}>OpenRouter API Key</div>
      <div
        style={{
          border: "1px solid var(--border-2)",
          borderRadius: "var(--radius)",
          padding: 10,
          background: "var(--surface-2)",
        }}
      >
        {hasApiKey && !editing ? (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <div style={{ minWidth: 0 }}>
              <strong>Key configured</strong>
              <span style={{ marginLeft: 8, fontSize: 11, color: "var(--ok)" }}>active</span>
              <div style={{ fontSize: 11, opacity: 0.65 }}>sk-or-•••••••••••••••••</div>
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <button
                className="reject"
                style={{ padding: "4px 10px", fontSize: 12 }}
                disabled={busy}
                onClick={() => { setEditing(true); setError(null); }}
              >
                Replace
              </button>
              <button
                className="reject"
                style={{ padding: "4px 10px", fontSize: 12 }}
                disabled={busy}
                onClick={remove}
              >
                Remove
              </button>
            </div>
          </div>
        ) : (
          <div>
            <input
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void save(); }}
              placeholder="sk-or-v1-…"
              autoComplete="off"
            />
            <div className="actions" style={{ marginTop: 10 }}>
              {hasApiKey && (
                <button
                  className="reject"
                  disabled={busy}
                  onClick={() => { setEditing(false); setValue(""); setError(null); }}
                >
                  Cancel
                </button>
              )}
              <button className="approve" disabled={busy || !value.trim()} onClick={save}>
                Save
              </button>
            </div>
          </div>
        )}
        {error && (
          <div style={{ marginTop: 8, fontSize: 12, color: "var(--err, #e5534b)" }}>{error}</div>
        )}
        <p style={{ fontSize: 11, opacity: 0.65, margin: "8px 0 0" }}>
          Stored encrypted on this device and used for all chats. Get a key at
          openrouter.ai/keys.
        </p>
      </div>
    </section>
  );
}

function ModelRow({
  model,
  active,
  onUse,
  onEdit,
  onDelete,
}: {
  model: ModelOption;
  active: boolean;
  onUse(): void;
  onEdit?(): void;
  onDelete?(): void;
}) {
  return (
    <div
      style={{
        border: "1px solid var(--border-2)",
        borderRadius: "var(--radius)",
        padding: 10,
        background: "var(--surface-2)",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
      }}
    >
      <div style={{ minWidth: 0 }}>
        <strong>{model.name}</strong>
        {active && (
          <span style={{ marginLeft: 8, fontSize: 11, color: "var(--ok)" }}>active</span>
        )}
        {model.reasoning && (
          <span style={{ marginLeft: 8, fontSize: 11, opacity: 0.7 }}>· reasoning</span>
        )}
        <div style={{ fontSize: 11, opacity: 0.65, overflow: "hidden", textOverflow: "ellipsis" }}>
          {model.id}
        </div>
      </div>
      <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
        <button
          className={active ? "approve" : "reject"}
          style={{ padding: "4px 10px", fontSize: 12 }}
          disabled={active}
          onClick={onUse}
        >
          {active ? "In use" : "Use"}
        </button>
        {onEdit && (
          <button className="reject" style={{ padding: "4px 10px", fontSize: 12 }} onClick={onEdit}>
            Edit
          </button>
        )}
        {onDelete && (
          <button className="reject" style={{ padding: "4px 10px", fontSize: 12 }} onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

type ProbeState = "idle" | "probing" | "supported" | "unsupported" | "unknown";

function ModelForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial?: ModelOption;
  onSubmit(values: SubmitValues): void;
  onCancel(): void;
}) {
  const [id, setId] = useState(initial?.id ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [reasoning, setReasoning] = useState(initial?.reasoning ?? false);
  // Tracks the auto-detection so the user knows whether the checkbox was set by
  // a catalog lookup or left to them. Manual edits to the checkbox win.
  const [probe, setProbe] = useState<ProbeState>("idle");
  const isEdit = !!initial;
  const canSubmit = id.trim().length > 0;

  async function detectReasoning() {
    const trimmed = id.trim();
    if (!trimmed) return;
    setProbe("probing");
    try {
      const result = await window.api.models.supportsReasoning(trimmed);
      if (result === null) {
        setProbe("unknown");
      } else {
        setProbe(result ? "supported" : "unsupported");
        setReasoning(result);
      }
    } catch {
      setProbe("unknown");
    }
  }

  return (
    <div
      style={{
        border: "1px solid var(--border-2)",
        borderRadius: "var(--radius)",
        padding: 10,
        background: "var(--surface-2)",
      }}
    >
      <label style={{ fontSize: 12, opacity: 0.8 }}>Model ID</label>
      <input
        value={id}
        onChange={(e) => setId(e.target.value)}
        onBlur={() => { if (!isEdit) void detectReasoning(); }}
        disabled={isEdit}
        placeholder="anthropic/claude-opus-4.8"
      />
      <label style={{ fontSize: 12, opacity: 0.8, marginTop: 8, display: "block" }}>
        Display name (optional)
      </label>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Claude Opus 4.8"
      />
      <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10, fontSize: 12 }}>
        <input
          type="checkbox"
          checked={reasoning}
          onChange={(e) => setReasoning(e.target.checked)}
          style={{ width: "auto" }}
        />
        Supports reasoning (thinking)
        <span style={{ marginLeft: 6, opacity: 0.7 }}>
          {probe === "probing" && "· checking OpenRouter…"}
          {probe === "supported" && "· auto-detected"}
          {probe === "unsupported" && "· auto-detected"}
          {probe === "unknown" && "· couldn't verify, set manually"}
        </span>
      </label>
      <div className="actions" style={{ marginTop: 12 }}>
        <button className="reject" onClick={onCancel}>Cancel</button>
        <button
          className="approve"
          disabled={!canSubmit}
          onClick={() => onSubmit({ id: id.trim(), name: name.trim(), reasoning })}
        >
          {isEdit ? "Save" : "Add"}
        </button>
      </div>
    </div>
  );
}
