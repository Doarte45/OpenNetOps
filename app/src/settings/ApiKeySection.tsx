// The OpenRouter API key on the OpenRouter card in Settings. The key never
// comes back to the renderer: main says only whether one is set.

import { useState } from "react";
import { useModels } from "../agent/modelStore";

export function ApiKeySection() {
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
      <div className="settings-field-label">API key</div>
      <div>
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
          Stored encrypted on this device and used by OpenRouter threads. Get a key at
          openrouter.ai/keys.
        </p>
      </div>
    </section>
  );
}
