// "Check for updates" and the automatic-check setting, for the Help overlay
// footer. Nothing shows when updates are off (dev runs,
// OPENNETOPS_DISABLE_UPDATES=1).
import { useEffect } from "react";
import { checkForUpdatesNow, initUpdates, setAutoCheck, useUpdates } from "./updateStore";

export function UpdateControls() {
  const enabled = useUpdates((s) => s.settings.enabled);
  const auto = useUpdates((s) => s.settings.auto);
  const checking = useUpdates((s) => s.checking);
  useEffect(initUpdates, []);
  if (!enabled) return null;
  return (
    <span className="update-controls">
      <label>
        <input type="checkbox" checked={auto} onChange={(e) => void setAutoCheck(e.target.checked)} /> Check
        automatically
      </label>
      <button disabled={checking} onClick={() => void checkForUpdatesNow()}>
        {checking ? "Checking…" : "Check for updates"}
      </button>
    </span>
  );
}
