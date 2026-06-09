import { PREMADE_MODELS, resolveModel, THINKING_LEVELS, type ThinkingLevel } from "./models";
import { useModels } from "./modelStore";

interface Props {
  /** Open the model manager modal (owned by App, like the other modals). */
  onManage(): void;
}

const LEVEL_LABEL: Record<ThinkingLevel, string> = {
  off: "No reasoning",
  low: "Reasoning: low",
  medium: "Reasoning: medium",
  high: "Reasoning: high",
};

/** Compact model picker shown at the top of the chat panel. Premade and custom
 *  models are grouped; a reasoning-effort dropdown sits alongside (disabled for
 *  models that don't support reasoning); a "Manage" button opens the modal. */
export function ModelSelector({ onManage }: Props) {
  const selectedModelId = useModels((s) => s.selectedModelId);
  const customModels = useModels((s) => s.customModels);
  const setSelected = useModels((s) => s.setSelected);
  const thinkingLevel = useModels((s) => s.thinkingLevel);
  const setThinkingLevel = useModels((s) => s.setThinkingLevel);

  // If the selected id isn't in either list (e.g. a custom that was deleted on
  // another run), surface it so the <select> stays controlled and shows it.
  const known =
    PREMADE_MODELS.some((m) => m.id === selectedModelId) ||
    customModels.some((m) => m.id === selectedModelId);
  const supportsReasoning = resolveModel(selectedModelId, customModels).reasoning;

  return (
    <div className="model-selector">
      <label htmlFor="model-select" style={{ fontSize: 11, opacity: 0.7 }}>
        Model
      </label>
      <select
        id="model-select"
        value={selectedModelId}
        onChange={(e) => setSelected(e.target.value)}
        style={{ flex: 1, minWidth: 0 }}
        title={selectedModelId}
      >
        {!known && <option value={selectedModelId}>{selectedModelId}</option>}
        <optgroup label="Premade">
          {PREMADE_MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </optgroup>
        {customModels.length > 0 && (
          <optgroup label="Custom">
            {customModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <select
        aria-label="Reasoning effort"
        value={thinkingLevel}
        onChange={(e) => setThinkingLevel(e.target.value as ThinkingLevel)}
        disabled={!supportsReasoning}
        title={
          supportsReasoning
            ? "Reasoning effort for this model"
            : "This model doesn't support reasoning"
        }
      >
        {THINKING_LEVELS.map((lvl) => (
          <option key={lvl} value={lvl}>
            {LEVEL_LABEL[lvl]}
          </option>
        ))}
      </select>
      <button
        className="reject"
        style={{ padding: "4px 10px", fontSize: 12 }}
        onClick={onManage}
        title="Add or remove custom models"
      >
        Manage
      </button>
    </div>
  );
}
