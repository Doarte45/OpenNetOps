import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Agent } from "@earendil-works/pi-agent-core";
import { SidecarClient } from "./lib/sidecar";
import { ChatPanel } from "./agent/ChatPanel";
import { UnlockModal } from "./credentials/UnlockModal";
import { CredentialManagerModal } from "./credentials/CredentialManagerModal";
import { createAgent } from "./agent/agent";
import type { ApprovalDecision, ApprovalRequest, TopologyView } from "./agent/tools";
import { NodePalette } from "./editor/NodePalette";
import { Canvas } from "./editor/Canvas";
import { CanvasToolbar } from "./editor/CanvasToolbar";
import { FileMenu } from "./editor/FileMenu";
import { Inspector } from "./editor/Inspector";
import { ValidationPanel } from "./editor/ValidationPanel";
import { useTopology } from "./editor/topologyStore";

interface PendingApproval {
  request: ApprovalRequest;
  resolve(decision: ApprovalDecision): void;
}

export function App() {
  const [sidecar, setSidecar] = useState<SidecarClient | null>(null);
  const [sidecarErr, setSidecarErr] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [credsUnlocked, setCredsUnlocked] = useState(false);
  const [, setCredPath] = useState<string | null>(null);
  const [credentialRefs, setCredentialRefs] = useState<string[]>([]);
  const [credentialManagerOpen, setCredentialManagerOpen] = useState(false);
  const [vendors, setVendors] = useState<string[]>([]);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [showInterfaceLabels, setShowInterfaceLabels] = useState<boolean>(() => {
    const stored = localStorage.getItem("opennetops.showInterfaceLabels");
    return stored === null ? true : stored === "true";
  });

  // ---- topology (from Zustand) ----
  const tNodes = useTopology((s) => s.nodes);
  const tLinks = useTopology((s) => s.links);
  const tName = useTopology((s) => s.name);
  const tDirty = useTopology((s) => s.dirty);
  const tFilePath = useTopology((s) => s.filePath);
  const newProject = useTopology((s) => s.newProject);
  const loadFromJSON = useTopology((s) => s.loadFromJSON);
  const toJSON = useTopology((s) => s.toJSON);
  const setFilePath = useTopology((s) => s.setFilePath);
  const markClean = useTopology((s) => s.markClean);
  const setBackendWarnings = useTopology((s) => s.setBackendWarnings);

  // Build the TopologyView the agent sees from the same store, derived.
  const topologyView: TopologyView = useMemo(() => {
    const nameById = new Map(tNodes.map((n) => [n.id, n.name]));
    return {
      devices: tNodes
        .filter((n) => !!n.netops?.vendor)
        .map((n) => ({
          name: n.name,
          vendor: n.netops!.vendor,
          mgmt_ip: n.netops!.mgmt_ip,
          tags: n.netops!.tags ?? [],
        })),
      links: tLinks
        .map((l) => {
          const src = nameById.get(l.source);
          const tgt = nameById.get(l.target);
          if (!src || !tgt) return null;
          return {
            source: src,
            source_interface: l.source_interface,
            target: tgt,
            target_interface: l.target_interface,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    };
  }, [tNodes, tLinks]);
  const topologyViewRef = useRef<TopologyView>(topologyView);
  topologyViewRef.current = topologyView;

  // ---- bring up sidecar on mount ----
  useEffect(() => {
    (async () => {
      try {
        const info = await window.api.getSidecar();
        const client = new SidecarClient(info);
        setSidecar(client);
        try {
          const { vendors } = await client.vendors();
          setVendors(vendors);
        } catch {
          /* will retry once unlocked */
        }
      } catch (e) {
        setSidecarErr(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);

  // ---- approval bridge (with flushSync so the bubble renders immediately) ----
  const requestApproval = useCallback((request: ApprovalRequest): Promise<ApprovalDecision> => {
    return new Promise((resolve) => {
      flushSync(() => {
        setPendingApproval({
          request,
          resolve: (decision) => {
            setPendingApproval(null);
            resolve(decision);
          },
        });
      });
    });
  }, []);

  // ---- build agent when prerequisites land ----
  useEffect(() => {
    if (!sidecar || !unlocked) return;
    setAgent(
      createAgent({
        sidecar,
        getTopology: () => topologyViewRef.current,
        requestApproval,
      }),
    );
  }, [sidecar, unlocked, requestApproval]);

  // ---- push topology to sidecar whenever the document changes ----
  // Debounced so that dragging a node doesn't fire one HTTP request per frame.
  const lastPushedRef = useRef<string>("");
  useEffect(() => {
    if (!sidecar) return;
    const handle = setTimeout(() => {
      const doc = toJSON();
      const serialized = JSON.stringify(doc);
      if (serialized === lastPushedRef.current) return;
      lastPushedRef.current = serialized;
      sidecar
        .setTopology(doc)
        .then((res) => setBackendWarnings(res.warnings ?? []))
        .catch((e) => console.warn("setTopology failed:", e));
    }, 300);
    return () => clearTimeout(handle);
  }, [sidecar, tNodes, tLinks, tName, toJSON, setBackendWarnings]);

  // ---- file menu actions ----
  async function onOpen() {
    const file = await window.api.openTopologyFile();
    if (!file) return;
    try {
      const doc = JSON.parse(file.contents);
      loadFromJSON(doc, file.path);
    } catch (e) {
      alert(`Failed to parse topology JSON: ${e}`);
    }
  }
  async function onSave(): Promise<boolean> {
    try {
      const saved = await window.api.saveTopology(toJSON(), `${tName}.onops`);
      if (!saved) return false; // user cancelled the first-time dialog
      setFilePath(saved);
      markClean();
      return true;
    } catch (e) {
      alert(`Failed to save: ${e}`);
      return false;
    }
  }
  async function onSaveAs() {
    try {
      const saved = await window.api.saveTopologyAs(toJSON(), `${tName}.onops`);
      if (!saved) return;
      setFilePath(saved);
      markClean();
    } catch (e) {
      alert(`Failed to save: ${e}`);
    }
  }
  function onNew() {
    if (tDirty && !confirm("Discard unsaved changes?")) return;
    window.api.resetTopologyPath();
    newProject();
  }

  // ---- status indicator ----
  const status = useMemo(() => {
    if (sidecarErr) return { kind: "err" as const, text: sidecarErr };
    if (!sidecar) return { kind: "" as const, text: "starting sidecar…" };
    const filePart = tFilePath ? tFilePath.split(/[\\/]/).pop() : "(unsaved)";
    const dirtyMark = tDirty ? " •" : "";
    const credPart = unlocked ? `${credentialRefs.length} cred(s)` : "no creds";
    return { kind: "ok" as const, text: `${filePart}${dirtyMark} · ${credPart}` };
  }, [sidecarErr, sidecar, tFilePath, tDirty, unlocked, credentialRefs.length]);

  // Keyboard shortcuts: Ctrl/Cmd+S Save, Ctrl/Cmd+Shift+S Save As, Ctrl/Cmd+O Open, Ctrl/Cmd+N New.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        if (e.shiftKey) void onSaveAs();
        else void onSave();
      } else if (key === "o") {
        e.preventDefault();
        void onOpen();
      } else if (key === "n") {
        e.preventDefault();
        onNew();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="app">
      <div className="toolbar">
        <strong>OpenNetOps</strong>
        <FileMenu
          canSave={tDirty || !tFilePath}
          credentialsUnlocked={credsUnlocked}
          onNew={onNew}
          onOpen={() => void onOpen()}
          onSave={() => void onSave()}
          onSaveAs={() => void onSaveAs()}
          onOpenCredentialManager={() => setCredentialManagerOpen(true)}
        />
        <label className="toggle" title="Show interface labels at each end of every link">
          <input
            type="checkbox"
            checked={showInterfaceLabels}
            onChange={(e) => {
              setShowInterfaceLabels(e.target.checked);
              localStorage.setItem("opennetops.showInterfaceLabels", String(e.target.checked));
            }}
          />
          Interfaces
        </label>
        <ValidationPanel />
        <span className={`status ${status.kind}`}>{status.text}</span>
      </div>
      <CanvasToolbar />

      {sidecar && credentialManagerOpen && credsUnlocked && (
        <CredentialManagerModal
          sidecar={sidecar}
          initialRefs={credentialRefs}
          onRefsChanged={setCredentialRefs}
          onClose={() => setCredentialManagerOpen(false)}
        />
      )}

      {sidecar && !unlocked && (
        <UnlockModal
          sidecar={sidecar}
          onUnlocked={(path, refs) => {
            setCredPath(path);
            setCredentialRefs(refs);
            setCredsUnlocked(true);
            setUnlocked(true);
          }}
          onSkip={() => setUnlocked(true)}
        />
      )}

      <div className="workspace">
        <NodePalette />
        <Canvas showInterfaceLabels={showInterfaceLabels} />
        <div className="right-col">
          <Inspector vendors={vendors} credentialRefs={credentialRefs} />
          {agent ? (
            <ChatPanel agent={agent} disabled={!unlocked} pendingApproval={pendingApproval} />
          ) : (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", color: "#8b949e", padding: 20, fontSize: 12 }}>
              {sidecarErr ? `Startup error: ${sidecarErr}` : unlocked ? "Initializing agent…" : "Waiting for credentials…"}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
