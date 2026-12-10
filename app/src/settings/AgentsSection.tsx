// Settings → Agents: the harness new threads start on, and a card per
// harness saying whether it can run and why not.

import { useEffect } from "react";
import { useChatSessions, type ChatSession } from "../agent/chatSessionStore";
import { useCliStatus } from "../agent/cliStatusStore";
import { HARNESSES } from "../agent/harnessRegistry";
import { HarnessMark } from "../agent/HarnessMark";
import { ModelPicker } from "../agent/ModelPicker";
import { useModels } from "../agent/modelStore";
import { AGENT_HARNESSES, CLI_HARNESSES, type AgentHarness } from "../types/harness";
import { Select } from "../ui/Select";
import { ApiKeySection } from "./ApiKeySection";
import { CliHarnessCard, StatusBadge } from "./CliHarnessCard";
import { noneReady, useReadiness } from "./readiness";

export function AgentsSection({
  focus,
  onOpenThread,
}: {
  /** The card to scroll into view. */
  focus: AgentHarness | null;
  onOpenThread(session: ChatSession): void;
}) {
  const readiness = useReadiness();
  const defaultHarness = useChatSessions((s) => s.defaultHarness);
  const setDefaultHarness = useChatSessions((s) => s.setDefaultHarness);

  // Opening Settings re-checks every install, so the cards are current.
  useEffect(() => {
    for (const h of CLI_HARNESSES) void useCliStatus.getState().refresh(h);
  }, []);

  useEffect(() => {
    if (focus) document.getElementById(`settings-harness-${focus}`)?.scrollIntoView({ block: "start" });
  }, [focus]);

  return (
    <div className="settings-section">
      {noneReady(readiness) && (
        <p className="settings-note warn">
          Set up at least one agent to start: install and sign in to one of the CLIs below, or add an OpenRouter API
          key.
        </p>
      )}

      <section className="settings-row">
        <div>
          <div className="settings-row-title">Default harness</div>
          <div className="settings-muted">New threads start on it. Each thread keeps the one it started on.</div>
        </div>
        <div className="settings-row-control">
          <Select<AgentHarness>
            value={defaultHarness}
            items={AGENT_HARNESSES.map((h) => ({ value: h, label: HARNESSES[h].label }))}
            onChange={setDefaultHarness}
            ariaLabel="Default harness"
          />
        </div>
      </section>
      {readiness[defaultHarness] === false && (
        <p className="settings-note warn">
          {HARNESSES[defaultHarness].label} isn't set up yet, so new threads will show how to set it up.
        </p>
      )}

      {CLI_HARNESSES.map((h) => (
        <CliHarnessCard key={h} harness={h} onOpenThread={onOpenThread} />
      ))}
      <PiCard ready={readiness.pi} />
    </div>
  );
}

function PiCard({ ready }: { ready: boolean | null }) {
  const activeHarness = useModels((s) => s.harness);
  return (
    <section className="settings-card" id="settings-harness-pi">
      <div className="settings-card-head">
        <HarnessMark harness="pi" labelled={false} />
        <span className="settings-card-title">{HARNESSES.pi.label}</span>
        <StatusBadge
          label={ready === null ? "Checking…" : ready ? "Ready" : "No API key"}
          tone={ready === null ? "muted" : ready ? "ok" : "err"}
        />
      </div>
      <p className="settings-muted">
        Runs the pi agent in OpenNetOps on any tool-capable model on OpenRouter, billed to your OpenRouter key.
      </p>
      <ApiKeySection />
      <section>
        <div className="settings-field-label">Models</div>
        {activeHarness === "pi" ? (
          <>
            <p className="settings-muted">
              Star a model to pin it to the top of the picker. Models ending in <code>-latest</code> always use the
              newest version in their family.
            </p>
            <ModelPicker variant="inline" />
          </>
        ) : (
          <p className="settings-muted">
            Open an OpenRouter thread to pick and star its models here, or use the model chip under its composer.
          </p>
        )}
      </section>
    </section>
  );
}
