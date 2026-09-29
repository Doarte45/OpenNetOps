import { useState } from "react";
import { ModelPicker } from "./ModelPicker";
import { useModels } from "./modelStore";

interface Props {
  onClose(): void;
}

/** OpenRouter API key plus the full model list, where models are picked and
 *  starred. The list is the same ModelPicker the composer chip opens.
 *  Mirrors the structure of CredentialManagerModal. */
export function ModelManagerModal({ onClose }: Props) {
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: 560 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Models</h2>
          <button className="reject" onClick={onClose}>Close</button>
        </div>
        <p style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>
          Every tool-capable model on OpenRouter is listed here. Star a model to
          pin it to the top of the picker. Models ending in <code>-latest</code>{" "}
          always use the newest version in their family. The selected model is
          used for all chats.
        </p>

        <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 12 }}>
          <ApiKeySection />

          <section>
            <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 6 }}>Models</div>
            <ModelPicker variant="inline" />
          </section>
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
