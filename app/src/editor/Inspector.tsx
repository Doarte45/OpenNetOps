import { useEffect, useMemo, useState } from "react";
import { useTopology, type OnopsLink, type OnopsNode, type OnopsShape } from "./topologyStore";
import { parseInterfaceName } from "./interfaces";
import { consoleLoginRequired, deriveReadiness, statusClass, statusLabel } from "./readiness";
import { symbolByKind } from "./symbols";
import { IconClose, IconMore } from "../ui/icons";
import { MenuButton } from "./MenuButton";
import { removeSelectionAfter } from "./removeSelection";
import { confirmDialog, notifyError } from "../ui/notify";
import { rememberTemplateDefault } from "../gns3/templateDefaults";
import { useGns3 } from "../gns3/gns3Store";
import { useCredentialRefs } from "./credentialRefsStore";
import {
  confirmGns3Removal,
  freeGns3Ports,
  getGns3Templates,
  isGns3Managed,
  nodeFromTemplate,
} from "../gns3/gns3Sync";
import { templatesForKind } from "../gns3/Gns3TemplatePicker";
import type { Gns3Template } from "../lib/sidecar";

interface Props {
  vendors: string[];
  credentialRefs: string[];
}

const VENDOR_LABELS: Record<string, string> = {
  fake: "Simulated",
  linux: "Linux",
  cisco_ios: "Cisco IOS",
  cisco_xe: "Cisco IOS-XE",
  cisco_xr: "Cisco IOS-XR",
  cisco_nxos: "Cisco NX-OS",
  cisco_asa: "Cisco ASA",
  arista_eos: "Arista EOS",
  juniper_junos: "Juniper Junos",
  mikrotik_routeros: "MikroTik RouterOS",
  vyos: "VyOS",
  vpcs: "GNS3 VPCS",
  huawei_vrp: "Huawei VRP",
};

/** Human name for a netmiko device type; unknown ones fall back to the id. */
export function vendorLabel(v: string): string {
  return VENDOR_LABELS[v] ?? v;
}

/** Tags as removable chips with an inline field; Enter or comma adds. */
function TagInput({ tags, onChange }: { tags: string[]; onChange(tags: string[]): void }) {
  const [draft, setDraft] = useState("");
  function commit(raw: string) {
    const add = raw.split(",").map((t) => t.trim()).filter(Boolean);
    if (add.length === 0) return;
    onChange([...tags, ...add.filter((t) => !tags.includes(t))]);
    setDraft("");
  }
  return (
    <div className="tag-input" onClick={(e) => (e.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()}>
      {tags.map((t) => (
        <span key={t} className="tag-chip">
          {t}
          <button
            aria-label={`Remove tag ${t}`}
            title={`Remove ${t}`}
            onClick={() => onChange(tags.filter((x) => x !== t))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        value={draft}
        placeholder={tags.length ? "" : "Add a tag…"}
        onChange={(e) => {
          const v = e.target.value;
          if (v.includes(",")) commit(v);
          else setDraft(v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit(draft);
          else if (e.key === "Backspace" && !draft && tags.length) onChange(tags.slice(0, -1));
        }}
        onBlur={() => commit(draft)}
      />
    </div>
  );
}

export function Inspector({ vendors, credentialRefs }: Props) {
  const selection = useTopology((s) => s.selection);
  const nodes = useTopology((s) => s.nodes);
  const links = useTopology((s) => s.links);
  const removeSelected = useTopology((s) => s.removeSelected);

  if (selection.length === 0) {
    return (
      <div className="inspector empty">
        Select a node or link on the canvas to edit its properties.
      </div>
    );
  }

  if (selection.length > 1) {
    const nodeCount = selection.filter((s) => s.kind === "node").length;
    const edgeCount = selection.filter((s) => s.kind === "edge").length;
    return (
      <div className="inspector">
        <div className="inspector-header">
          <span className="kind-tag">multi</span>
          <button
            className="reject small"
            onClick={() => void removeSelectionAfter(confirmGns3Removal, removeSelected)}
          >
            Delete all
          </button>
        </div>
        <div className="hint">
          {nodeCount} node{nodeCount === 1 ? "" : "s"}, {edgeCount} link{edgeCount === 1 ? "" : "s"} selected.
          Drag any selected node to move them as a group.
        </div>
      </div>
    );
  }

  const sel = selection[0];
  if (sel.kind === "node") {
    const node = nodes.find((n) => n.id === sel.id);
    if (!node) return null;
    if (node.shape) return <ShapeInspector node={node} />;
    return <NodeInspector node={node} vendors={vendors} credentialRefs={credentialRefs} />;
  }
  const edge = links.find((l) => l.id === sel.id);
  if (!edge) return null;
  return <EdgeInspector edge={edge} />;
}

function NodeInspector({
  node,
  vendors,
  credentialRefs,
}: {
  node: OnopsNode;
  vendors: string[];
  credentialRefs: string[];
}) {
  const updateNode = useTopology((s) => s.updateNode);
  const updateNetops = useTopology((s) => s.updateNetops);
  const removeNode = useTopology((s) => s.removeNode);
  const backendWarnings = useTopology((s) => s.backendWarnings);
  const knownCredentialRefs = useCredentialRefs((s) => s.known);

  const [name, setName] = useState(node.name);
  useEffect(() => setName(node.name), [node.id, node.name]);

  const netops = node.netops ?? { vendor: "fake", mgmt_ip: "" };
  const fakeMode = netops.vendor === "fake";
  const transport = netops.transport ?? "ssh";
  const gns3 = node.gns3;
  const gns3Pending = !!gns3 && !gns3.node_id;
  const docLinked = useTopology((s) => !!s.gns3Link);
  const gns3Status = useGns3((s) => (gns3?.node_id ? s.status[gns3.node_id] : undefined));
  const gns3Busy = useGns3((s) => (gns3 ? !!s.busy[gns3.node_id] : false));
  const gns3Live = useGns3((s) => s.live);
  const gns3Act = useGns3((s) => s.act);

  /** Set vendor or credential. On a GNS3 node the choice is remembered for
   *  its template and copied to the other nodes of that template that don't
   *  have one yet, so a 20-node lab needs one pick, not twenty. */
  function setTemplateField(field: "vendor" | "credential_ref", value: string) {
    updateNetops(node.id, { [field]: value }, { coalesceKey: `${node.id}:${field}` });
    const templateId = node.gns3?.template_id;
    if (!templateId || !value) return;
    rememberTemplateDefault(templateId, { [field]: value });
    for (const other of useTopology.getState().nodes) {
      if (
        other.id !== node.id &&
        other.gns3?.template_id === templateId &&
        other.netops &&
        !other.netops[field]
      ) {
        updateNetops(other.id, { [field]: value }, { recordHistory: false });
      }
    }
  }
  const sym = symbolByKind(node.kind);
  const links = useTopology((s) => s.links);
  const allNodes = useTopology((s) => s.nodes);
  const interfaces = useMemo(() => {
    const nameOf = (id: string) => allNodes.find((n) => n.id === id)?.name ?? "?";
    return links
      .filter((l) => l.source === node.id || l.target === node.id)
      .map((l) => {
        const out = l.source === node.id;
        return {
          id: l.id,
          local: (out ? l.source_interface : l.target_interface) ?? "",
          peer: nameOf(out ? l.target : l.source),
          remote: (out ? l.target_interface : l.source_interface) ?? "",
        };
      })
      .sort((a, b) => a.local.localeCompare(b.local, undefined, { numeric: true }));
  }, [links, allNodes, node.id]);
  const readiness = useMemo(
    () => deriveReadiness(node, backendWarnings, knownCredentialRefs),
    [node, backendWarnings, knownCredentialRefs],
  );

  return (
    <div className="inspector">
      <div className="inspector-header device">
        {sym ? (
          <img className="inspector-symbol" src={sym.symbol} alt="" draggable={false} />
        ) : (
          <span className="inspector-symbol" />
        )}
        <div className="inspector-titles">
          <div className="inspector-name">{node.name || "Unnamed"}</div>
          <div className="inspector-kind">{sym?.label ?? node.kind}</div>
        </div>
        <MenuButton
          label={<IconMore />}
          ariaLabel="More actions"
          align="right"
          className="icon-btn"
          items={[
            {
              label: `Delete ${node.name || "device"}`,
              shortcut: "Del",
              danger: true,
              run: async () => {
                const ok =
                  gns3?.node_id && useTopology.getState().gns3Link
                    ? await confirmGns3Removal([node.id])
                    : await confirmDialog({ title: `Delete ${node.name}?`, confirmLabel: "Delete", danger: true });
                // The dialog doesn't freeze the app: skip a node gone meanwhile.
                if (ok && useTopology.getState().nodes.some((n) => n.id === node.id)) removeNode(node.id);
              },
            },
          ]}
        />
        <button
          className="icon-btn"
          title="Close (Esc)"
          aria-label="Close inspector"
          onClick={() => useTopology.getState().clearSelection()}
        >
          <IconClose />
        </button>
      </div>

      {readiness.status !== "fake" && (
      <div className={`readiness-summary ${statusClass(readiness.status)}`}>
        <span className={`readiness-pill ${statusClass(readiness.status)}`}>
          <span className={`readiness-dot ${statusClass(readiness.status)}`} />
          {statusLabel(readiness.status)}
        </span>
        {readiness.reasons.length > 0 && (
          <ul className="readiness-reasons">
            {readiness.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        )}
      </div>
      )}

      <label className="first">Name</label>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => {
          const next = name.trim();
          if (next === node.name) return;
          const lower = next.toLowerCase();
          const clash = useTopology
            .getState()
            .nodes.some((n) => n.id !== node.id && n.name.toLowerCase() === lower);
          if (!next || clash) {
            // Device names are how the agent and the sidecar address nodes;
            // a duplicate would make commands ambiguous.
            if (clash) notifyError(`A node named "${next}" already exists.`);
            setName(node.name);
            return;
          }
          useTopology.getState().beginHistoryEntry();
          updateNode(node.id, { name: next });
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />

      {gns3 && (
        <div className="gns3-node-info">
          <div className="gns3-node-row">
            <span className={`gns3-status-dot ${gns3Status ?? "unknown"}`} />
            <span className="gns3-status-label">
              GNS3 ·{" "}
              {gns3Pending
                ? gns3Live
                  ? "creating…"
                  : "not created yet — waiting for the server"
                : gns3Status ?? (gns3Live ? "unknown" : "not connected")}
            </span>
            {gns3Live && !gns3Pending && (
              <span className="gns3-node-actions">
                {gns3Status === "started" ? (
                  <>
                    <button
                      disabled={gns3Busy}
                      onClick={() => void gns3Act("reload", [gns3.node_id])}
                    >
                      Reload
                    </button>
                    <button
                      disabled={gns3Busy}
                      onClick={() => void gns3Act("stop", [gns3.node_id])}
                    >
                      Stop
                    </button>
                  </>
                ) : (
                  <button
                    disabled={gns3Busy}
                    onClick={() => void gns3Act("start", [gns3.node_id])}
                  >
                    {gns3Busy ? "Starting…" : "Start"}
                  </button>
                )}
              </span>
            )}
          </div>
          {gns3.template_name && (
            <div className="hint">
              Template <strong>{gns3.template_name}</strong>
              {gns3.vendor_reason ? ` — OS ${gns3.vendor_reason}.` : ""}
            </div>
          )}
        </div>
      )}

      {docLinked && !gns3 && <CreateInGns3 node={node} live={gns3Live} />}

      <label>Vendor / OS</label>
      <select
        value={netops.vendor}
        onChange={(e) => setTemplateField("vendor", e.target.value)}
      >
        {!netops.vendor && <option value="">Choose the OS…</option>}
        {vendors.map((v) => (
          <option key={v} value={v}>
            {vendorLabel(v)}
          </option>
        ))}
      </select>

      {fakeMode ? (
        <div className="hint">
          Simulated — commands are answered locally, so no address or credential is needed.
        </div>
      ) : (
        <>
          <div className="inspector-section">Connection</div>
          <label className="first">Connect via</label>
          <select
            value={transport}
            onChange={(e) =>
              updateNetops(
                node.id,
                { transport: e.target.value as "ssh" | "console" },
                { coalesceKey: `${node.id}:transport` },
              )
            }
          >
            <option value="console">Console (telnet)</option>
            <option value="ssh" disabled={netops.vendor === "vpcs"}>
              SSH to management IP
            </option>
          </select>
          {transport === "console" ? (
            <div className="field-grid">
              <div>
                <label>Console host</label>
                <input
                  value={netops.console_host ?? ""}
                  onChange={(e) => updateNetops(node.id, { console_host: e.target.value }, { coalesceKey: `${node.id}:console_host` })}
                  placeholder="GNS3 server address"
                />
              </div>
              <div>
                <label>Port</label>
                <input
                  type="number"
                  value={netops.console_port ?? ""}
                  onChange={(e) => updateNetops(node.id, { console_port: Number(e.target.value) || undefined }, { coalesceKey: `${node.id}:console_port` })}
                  placeholder="5000"
                />
              </div>
            </div>
          ) : (
            <div className="field-grid">
              <div>
                <label>Management IP</label>
                <input
                  value={netops.mgmt_ip ?? ""}
                  onChange={(e) => updateNetops(node.id, { mgmt_ip: e.target.value }, { coalesceKey: `${node.id}:mgmt_ip` })}
                  placeholder="10.0.0.1"
                />
              </div>
              <div>
                <label>Port</label>
                <input
                  type="number"
                  value={netops.mgmt_port ?? 22}
                  onChange={(e) => updateNetops(node.id, { mgmt_port: Number(e.target.value) || 22 }, { coalesceKey: `${node.id}:mgmt_port` })}
                />
              </div>
            </div>
          )}
          {gns3 && transport === "ssh" && (
            <div className="hint">
              SSH needs the device to have a reachable management address. Switch back to
              console any time.
            </div>
          )}
          <label>Credential</label>
          <select
            value={netops.credential_ref ?? ""}
            onChange={(e) => setTemplateField("credential_ref", e.target.value)}
          >
            <option value="">
              {transport === "console" && !consoleLoginRequired(netops.vendor)
                ? "(none — console has no login)"
                : "(none)"}
            </option>
            {netops.credential_ref && !credentialRefs.includes(netops.credential_ref) && (
              // Assigned, but not in the list: the vault is locked, or the
              // credential was deleted. Show it rather than "(none)".
              <option value={netops.credential_ref}>
                {netops.credential_ref}
                {knownCredentialRefs ? " (not in vault)" : " (vault locked)"}
              </option>
            )}
            {credentialRefs.map((ref) => (
              <option key={ref} value={ref}>
                {ref}
              </option>
            ))}
          </select>
          {!knownCredentialRefs ? (
            <div className="hint">
              The credential vault is locked — unlock it to see or change credentials.
            </div>
          ) : (
            credentialRefs.length === 0 && (
              <div className="hint">
                No credentials yet. Open <strong>File → Manage credentials…</strong> to add one.
              </div>
            )
          )}
        </>
      )}

      <div className="inspector-section">
        Interfaces{" "}
        <span
          className="inspector-count"
          title={gns3?.ports?.length ? "Links in use / ports the GNS3 node has" : undefined}
        >
          {interfaces.length}
          {gns3?.ports?.length ? ` / ${gns3.ports.length}` : ""}
        </span>
      </div>
      {interfaces.length === 0 ? (
        <div className="hint">Not linked yet. Use the Link tool (L) to connect this device.</div>
      ) : (
        <ul className="iface-list">
          {interfaces.map((i) => (
            <li key={i.id}>
              <span className="iface-local">{i.local || "—"}</span>
              <span className="iface-arrow" aria-hidden="true">→</span>
              <span className="iface-peer">
                {i.peer}
                {i.remote && <span className="iface-remote"> {i.remote}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="inspector-section">Tags</div>
      <TagInput
        tags={netops.tags ?? []}
        onChange={(tags) => updateNetops(node.id, { tags }, { coalesceKey: `${node.id}:tags` })}
      />
    </div>
  );
}

function ShapeInspector({ node }: { node: OnopsNode }) {
  const updateShape = useTopology((s) => s.updateShape);
  const removeNode = useTopology((s) => s.removeNode);
  const reorderNode = useTopology((s) => s.reorderNode);
  const shape = node.shape as OnopsShape;
  const isText = shape.kind === "text";

  return (
    <div className="inspector">
      <div className="inspector-header">
        <span className="kind-tag">{shape.kind}</span>
        <button className="reject small" onClick={() => removeNode(node.id)}>
          Delete
        </button>
      </div>

      {isText ? (
        <>
          <label>Text</label>
          <input
            value={shape.text ?? ""}
            onChange={(e) => updateShape(node.id, { text: e.target.value }, { coalesceKey: `${node.id}:text` })}
          />
          <label>Font size</label>
          <input
            type="number"
            min={8}
            max={96}
            value={shape.fontSize ?? 16}
            onChange={(e) => updateShape(node.id, { fontSize: Number(e.target.value) || 16 }, { coalesceKey: `${node.id}:fontSize` })}
          />
          <label>Color</label>
          <input
            type="color"
            value={normalizeColor(shape.color ?? "#e6e6e6")}
            onChange={(e) => updateShape(node.id, { color: e.target.value }, { coalesceKey: `${node.id}:color` })}
          />
        </>
      ) : (
        <>
          <label>Label (optional)</label>
          <input
            value={shape.text ?? ""}
            onChange={(e) => updateShape(node.id, { text: e.target.value }, { coalesceKey: `${node.id}:text` })}
            placeholder="e.g. DMZ"
          />
          <div className="dim-grid">
            <label htmlFor={`w-${node.id}`}>Width</label>
            <label htmlFor={`h-${node.id}`}>Height</label>
            <input
              id={`w-${node.id}`}
              type="number"
              min={20}
              value={Math.round(shape.width)}
              onChange={(e) => updateShape(node.id, { width: Number(e.target.value) || shape.width }, { coalesceKey: `${node.id}:width` })}
            />
            <input
              id={`h-${node.id}`}
              type="number"
              min={20}
              value={Math.round(shape.height)}
              onChange={(e) => updateShape(node.id, { height: Number(e.target.value) || shape.height }, { coalesceKey: `${node.id}:height` })}
            />
          </div>
          <label>Fill</label>
          <div className="color-row">
            <input
              type="color"
              value={normalizeColor(shape.fill ?? "#1f6feb")}
              onChange={(e) => updateShape(node.id, { fill: e.target.value }, { coalesceKey: `${node.id}:fill` })}
            />
            <OpacitySlider
              value={shape.fillOpacity ?? 0.12}
              onChange={(v) => updateShape(node.id, { fillOpacity: v }, { coalesceKey: `${node.id}:fillOpacity` })}
            />
          </div>
          <label>Stroke</label>
          <div className="color-row">
            <input
              type="color"
              value={normalizeColor(shape.stroke ?? "#1f6feb")}
              onChange={(e) => updateShape(node.id, { stroke: e.target.value }, { coalesceKey: `${node.id}:stroke` })}
            />
            <OpacitySlider
              value={shape.strokeOpacity ?? 1}
              onChange={(v) => updateShape(node.id, { strokeOpacity: v }, { coalesceKey: `${node.id}:strokeOpacity` })}
            />
          </div>
          <label>Stroke width</label>
          <input
            type="number"
            min={0}
            max={20}
            step={0.5}
            value={shape.strokeWidth ?? 1.5}
            onChange={(e) =>
              updateShape(node.id, { strokeWidth: Number(e.target.value) || 0 }, { coalesceKey: `${node.id}:strokeWidth` })
            }
          />
        </>
      )}

      <label>Arrange</label>
      <div className="arrange-row">
        <button onClick={() => reorderNode(node.id, "back")} title="Send to back">
          ⤓ Back
        </button>
        <button onClick={() => reorderNode(node.id, "backward")} title="Send backward">
          ↓
        </button>
        <button onClick={() => reorderNode(node.id, "forward")} title="Bring forward">
          ↑
        </button>
        <button onClick={() => reorderNode(node.id, "front")} title="Bring to front">
          ⤒ Front
        </button>
      </div>
    </div>
  );
}

function OpacitySlider({
  value,
  onChange,
}: {
  value: number;
  onChange(v: number): void;
}) {
  return (
    <div className="opacity-slider">
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="opacity-readout">{Math.round(value * 100)}%</span>
    </div>
  );
}

// <input type="color"> requires #rrggbb. Strip any rgba()/named values down to a hex
// it can render; the underlying field still stores whatever the user picks.
function normalizeColor(c: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c;
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return "#" + c.slice(1).split("").map((ch) => ch + ch).join("");
  }
  return "#1f6feb";
}

function EdgeInspector({ edge }: { edge: OnopsLink }) {
  const sourceName = useTopology(
    (s) => s.nodes.find((n) => n.id === edge.source)?.name ?? "(unknown)",
  );
  const targetName = useTopology(
    (s) => s.nodes.find((n) => n.id === edge.target)?.name ?? "(unknown)",
  );
  const updateLink = useTopology((s) => s.updateLink);
  const removeLink = useTopology((s) => s.removeLink);
  const sourceNode = useTopology((s) => s.nodes.find((n) => n.id === edge.source));
  const targetNode = useTopology((s) => s.nodes.find((n) => n.id === edge.target));
  const allLinks = useTopology((s) => s.links);
  const portsOf = (n: OnopsNode | undefined) =>
    n && isGns3Managed(n) && n.gns3?.ports?.length ? n : null;
  const srcPorts = portsOf(sourceNode);
  const tgtPorts = portsOf(targetNode);

  const field = (end: "source" | "target", n: OnopsNode | null, label: string) => {
    const key = `${end}_interface` as const;
    const value = edge[key] ?? "";
    if (n) {
      // A GNS3 node: only its real, free ports can be chosen.
      const free = freeGns3Ports(n, allLinks, edge.id).map((p) => p.name);
      const options = value && !free.includes(value) ? [value, ...free] : free;
      return (
        <>
          <label>{label}</label>
          <select
            value={value}
            onChange={(e) => updateLink(edge.id, { [key]: e.target.value })}
          >
            {!value && <option value="">(picked when created)</option>}
            {options.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </>
      );
    }
    return (
      <InterfaceField
        label={label}
        value={value}
        onChange={(v) => updateLink(edge.id, { [key]: v }, { coalesceKey: `${edge.id}:${key}` })}
      />
    );
  };

  return (
    <div className="inspector">
      <div className="inspector-header">
        <span className="kind-tag">link</span>
        <button className="reject small" onClick={() => removeLink(edge.id)}>
          Delete
        </button>
      </div>

      {field("source", srcPorts, `${sourceName} interface`)}
      {field("target", tgtPorts, `${targetName} interface`)}

      {srcPorts || tgtPorts ? (
        <div className="hint">
          GNS3 ports in use on another link aren't offered. Changing one moves the cable in
          GNS3.
        </div>
      ) : (
        <div className="hint">
          Edit the prefix or just bump the number. Changing the device's vendor
          in its node inspector automatically rewrites these names to the new
          OS's convention (unless you've already customized them).
        </div>
      )}
    </div>
  );
}

/** On a GNS3-linked canvas, a device that exists only on the canvas (added
 *  while disconnected, or by the agent without a template): create it in
 *  the GNS3 project from a chosen template. */
function CreateInGns3({ node, live }: { node: OnopsNode; live: boolean }) {
  const [templates, setTemplates] = useState<Gns3Template[] | null>(null);
  const [choice, setChoice] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    getGns3Templates()
      .then((list) => {
        if (cancelled) return;
        const sorted = templatesForKind(list, node.kind, true);
        setTemplates(sorted);
        setChoice((c) => c || sorted[0]?.template_id || "");
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [live, node.kind]);

  function create() {
    const t = templates?.find((x) => x.template_id === choice);
    if (!t) return;
    const made = nodeFromTemplate(t, node);
    const store = useTopology.getState();
    store.beginHistoryEntry();
    store.updateNode(node.id, {
      node_type: made.node_type,
      gns3: made.gns3,
      netops: made.netops
        ? {
            ...made.netops,
            vendor: node.netops?.vendor && node.netops.vendor !== "fake" ? node.netops.vendor : made.netops.vendor,
            credential_ref: node.netops?.credential_ref || made.netops.credential_ref,
            ...(node.netops?.tags ? { tags: node.netops.tags } : {}),
          }
        : undefined,
    });
    // Its links get real GNS3 ports once it exists.
    for (const l of store.links) {
      if (l.source === node.id) store.patchLink(l.id, { source_interface: undefined });
      if (l.target === node.id) store.patchLink(l.id, { target_interface: undefined });
    }
  }

  return (
    <div className="gns3-node-info">
      <div className="gns3-node-row">
        <span className="gns3-status-dot unknown" />
        <span className="gns3-status-label">Canvas only — not in the GNS3 project</span>
      </div>
      {!live ? (
        <div className="hint">Connect to the GNS3 server to create it there.</div>
      ) : error ? (
        <div className="hint">{error}</div>
      ) : (
        <div className="gns3-create-row">
          <select value={choice} onChange={(e) => setChoice(e.target.value)} disabled={!templates}>
            {!templates && <option value="">Loading templates…</option>}
            {templates?.map((t) => (
              <option key={t.template_id} value={t.template_id}>
                {t.name}
              </option>
            ))}
          </select>
          <button disabled={!choice} onClick={create}>
            Create in GNS3
          </button>
        </div>
      )}
    </div>
  );
}

function InterfaceField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange(v: string): void;
}) {
  const parsed = useMemo(() => parseInterfaceName(value), [value]);
  const [forceFree, setForceFree] = useState(false);

  if (parsed && !forceFree) {
    return (
      <>
        <div className="field-row">
          <span className="field-label">{label}</span>
          <button
            className="link-button"
            type="button"
            onClick={() => setForceFree(true)}
            title="Switch to free-form text"
          >
            edit raw
          </button>
        </div>
        <div className="iface-split">
          <input
            className="iface-prefix"
            value={parsed.prefix}
            onChange={(e) => onChange(`${e.target.value}${parsed.number}`)}
          />
          <input
            className="iface-number"
            type="number"
            min={0}
            value={parsed.number}
            onChange={(e) => {
              const n = e.target.value.trim();
              if (n === "") return;
              onChange(`${parsed.prefix}${Number(n)}`);
            }}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <div className="field-row">
        <span className="field-label">{label}</span>
        {parsed && (
          <button
            className="link-button"
            type="button"
            onClick={() => setForceFree(false)}
            title="Back to prefix + number"
          >
            structured
          </button>
        )}
      </div>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. GigabitEthernet0/0"
      />
    </>
  );
}
