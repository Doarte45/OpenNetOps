import { useEffect, useMemo, useState } from "react";
import { useTopology, type OnopsLink, type OnopsNode, type OnopsShape } from "./topologyStore";
import { parseInterfaceName } from "./interfaces";
import { deriveReadiness, statusClass, statusLabel } from "./readiness";
import { symbolByKind } from "./symbols";
import { IconClose, IconMore } from "../ui/icons";
import { MenuButton } from "./MenuButton";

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
          <button className="reject small" onClick={() => removeSelected()}>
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

  const [name, setName] = useState(node.name);
  useEffect(() => setName(node.name), [node.id, node.name]);

  const netops = node.netops ?? { vendor: "fake", mgmt_ip: "" };
  const fakeMode = netops.vendor === "fake";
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
    () => deriveReadiness(node, backendWarnings),
    [node, backendWarnings],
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
              run: () => {
                if (confirm(`Delete ${node.name}?`)) removeNode(node.id);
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
            if (clash) alert(`A node named "${next}" already exists.`);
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

      <label>Vendor / OS</label>
      <select
        value={netops.vendor}
        onChange={(e) => updateNetops(node.id, { vendor: e.target.value }, { coalesceKey: `${node.id}:vendor` })}
      >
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
          <label>Credential</label>
          <select
            value={netops.credential_ref ?? ""}
            onChange={(e) => updateNetops(node.id, { credential_ref: e.target.value }, { coalesceKey: `${node.id}:credential_ref` })}
          >
            <option value="">(none)</option>
            {credentialRefs.map((ref) => (
              <option key={ref} value={ref}>
                {ref}
              </option>
            ))}
          </select>
          {credentialRefs.length === 0 && (
            <div className="hint">
              No credentials yet. Open <strong>File → Manage credentials…</strong> to add one.
            </div>
          )}
        </>
      )}

      <div className="inspector-section">
        Interfaces <span className="inspector-count">{interfaces.length}</span>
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

  return (
    <div className="inspector">
      <div className="inspector-header">
        <span className="kind-tag">link</span>
        <button className="reject small" onClick={() => removeLink(edge.id)}>
          Delete
        </button>
      </div>

      <InterfaceField
        label={`${sourceName} interface`}
        value={edge.source_interface ?? ""}
        onChange={(v) => updateLink(edge.id, { source_interface: v }, { coalesceKey: `${edge.id}:source_interface` })}
      />

      <InterfaceField
        label={`${targetName} interface`}
        value={edge.target_interface ?? ""}
        onChange={(v) => updateLink(edge.id, { target_interface: v }, { coalesceKey: `${edge.id}:target_interface` })}
      />

      <div className="hint">
        Edit the prefix or just bump the number. Changing the device's vendor
        in its node inspector automatically rewrites these names to the new
        OS's convention (unless you've already customized them).
      </div>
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
