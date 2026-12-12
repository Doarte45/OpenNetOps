import type { AgentHarness } from "../types/harness";
import { HarnessMark } from "./HarnessMark";
import {
  formatPrice,
  formatTokens,
  isNewModel,
  labelFor,
  reasoningSummary,
  reasoningSupport,
  supportsImages,
  vendorOf,
  type PickerRow,
} from "./models";

/** Picture icon marking models that accept images. */
function VisionBadge() {
  return (
    <span className="model-badge vision" title="Accepts images" aria-label="Accepts images">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
        <circle cx="5.5" cy="6.5" r="1.25" />
        <path d="M2 12l4-4 3 3 2-2 3.5 3.5" />
      </svg>
    </span>
  );
}

/** One model in a picker list: name, badges, meta line, Ctrl+N hint and star.
 *  `tag` names the row's harness where a list mixes harnesses. */
export function ModelRow(props: {
  row: PickerRow;
  index: number;
  active: boolean;
  selected: boolean;
  favorite: boolean;
  shortcut: number;
  tag?: AgentHarness;
  disabled?: string;
  onHover(): void;
  onPick(): void;
  onToggleFavorite(): void;
}) {
  const { option, info } = props.row;
  const meta = [vendorOf(option.id)];
  if (info?.contextLength) meta.push(`${formatTokens(info.contextLength)} ctx`);
  if (info?.inputPrice != null && info.outputPrice != null) {
    meta.push(`${formatPrice(info.inputPrice)} / ${formatPrice(info.outputPrice)}`);
  }
  const reasoning = reasoningSummary(reasoningSupport(option, info));
  if (reasoning) meta.push(reasoning);
  const cls = ["model-row"];
  if (props.active) cls.push("active");
  if (props.selected) cls.push("selected");
  if (props.disabled) cls.push("disabled");
  return (
    <div
      data-index={props.index}
      role="option"
      aria-selected={props.selected}
      aria-disabled={!!props.disabled}
      className={cls.join(" ")}
      onMouseMove={() => {
        if (!props.active) props.onHover();
      }}
      // Keep focus in the search box: a focused star button would be blurred
      // when starring moves its row into Favorites, killing keyboard nav.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (!props.disabled) props.onPick();
      }}
      title={props.disabled ?? option.id}
    >
      {props.tag && <HarnessMark harness={props.tag} />}
      <div className="model-row-main">
        <div className="model-row-name">
          {labelFor(option, info)}
          {supportsImages(option, info) && <VisionBadge />}
          {info && isNewModel(info) && <span className="model-badge">New</span>}
        </div>
        <div className="model-row-meta">{meta.join(" · ")}</div>
      </div>
      {props.shortcut > 0 && props.shortcut <= 9 && <span className="kbd">Ctrl+{props.shortcut}</span>}
      <button
        className={`model-star${props.favorite ? " on" : ""}`}
        title={props.favorite ? "Remove from favorites" : "Add to favorites"}
        aria-label={props.favorite ? "Remove from favorites" : "Add to favorites"}
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation();
          props.onToggleFavorite();
        }}
      >
        {props.favorite ? "★" : "☆"}
      </button>
    </div>
  );
}
