import { useId } from "react";
import { statusClass, statusLabel, type Readiness } from "./readiness";
import { IconChevronDown } from "../ui/icons";
import { useStoredState } from "../ui/useStoredState";
import type { NetopsConfig } from "../types/netops";
import { OpenTerminalButton } from "./OpenTerminalButton";

interface DeviceRef {
  name: string;
  netops?: NetopsConfig;
}

/** The status row, with a button to open a Terminal session on `device`. */
export function ReadinessRow({ readiness, device }: { readiness: Readiness; device: DeviceRef }) {
  return (
    <div className="readiness-row">
      <ReadinessSummary readiness={readiness} />
      <OpenTerminalButton name={device.name} netops={device.netops} />
    </div>
  );
}

/** The inspector's one-line status: the pill, and how many problems there
 *  are. The reasons open below it on request, and stay open or closed for
 *  every Device, so the fields under the row don't move as warnings come and
 *  go. A Ready, Simulated or diagram-only Device shows the pill alone. */
export function ReadinessSummary({ readiness }: { readiness: Readiness }) {
  const [open, setOpen] = useStoredState("readinessReasonsOpen", false);
  const listId = useId();
  const cls = statusClass(readiness.status);
  const count = readiness.issues.length;
  const pill = (
    <span className={`readiness-pill ${cls}`}>
      <span className={`readiness-dot ${cls}`} />
      <span className="readiness-label">{statusLabel(readiness.status)}</span>
    </span>
  );

  if (count === 0) return <div className={`readiness-summary ${cls}`}>{pill}</div>;
  return (
    <div className={`readiness-summary ${cls}`}>
      <button
        type="button"
        className="readiness-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
      >
        {pill}
        <span className="readiness-count">
          · {count} {count === 1 ? "issue" : "issues"}
        </span>
        <span className="readiness-chevron" aria-hidden="true">
          <IconChevronDown size={12} />
        </span>
      </button>
      {open && (
        <ul className="readiness-reasons" id={listId}>
          {readiness.issues.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
