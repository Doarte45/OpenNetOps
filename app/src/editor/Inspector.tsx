import { useEffect, useMemo, useState } from "react";
import { useTopology, type OnopsLink, type OnopsNode } from "./topologyStore";
import { parseInterfaceName } from "./interfaces";

interface Props {
  vendors: string[];
  credentialRefs: string[];
}

export function Inspector({ vendors, credentialRefs }: Props) {
  const selection = useTopology((s) => s.selection);
  const node = useTopology((s) =>
    selection?.kind === "node" ? s.nodes.find((n) => n.id === selection.id) ?? null : null,
  );
  const edge = useTopology((s) =>
    selection?.kind === "edge" ? s.links.find((l) => l.id === selection.id) ?? null : null,
  );

  if (node) {
    return <NodeInspector node={node} vendors={vendors} credentialRefs={credentialRefs} />;
  }
  if (edge) {
    return <EdgeInspector edge={edge} />;
  }
  return (
    <div className="inspector empty">
      Select a node or link on the canvas to edit its properties.
    </div>
  );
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

  const [name, setName] = useState(node.name);
  useEffect(() => setName(node.name), [node.id, node.name]);

  const netops = node.netops ?? { vendor: "fake", mgmt_ip: "" };
  const fakeMode = netops.vendor === "fake";

  return (
    <div className="inspector">
      <div className="inspector-header">
        <span className="kind-tag">{node.kind}</span>
        <button
          className="reject small"
          onClick={() => {
            if (confirm(`Delete ${node.name}?`)) removeNode(node.id);
          }}
        >
          Delete
        </button>
      </div>

      <label>Name</label>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name !== node.name && updateNode(node.id, { name })}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />

      <label>Vendor / OS</label>
      <select
        value={netops.vendor}
        onChange={(e) => updateNetops(node.id, { vendor: e.target.value })}
      >
        {vendors.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
      {fakeMode && (
        <div className="hint">Simulated device — no SSH, no credentials needed.</div>
      )}

      <label>Management IP</label>
      <input
        value={netops.mgmt_ip ?? ""}
        onChange={(e) => updateNetops(node.id, { mgmt_ip: e.target.value })}
        disabled={fakeMode}
        placeholder={fakeMode ? "(not used in fake mode)" : "10.0.0.1"}
      />

      <label>Management port</label>
      <input
        type="number"
        value={netops.mgmt_port ?? 22}
        onChange={(e) => updateNetops(node.id, { mgmt_port: Number(e.target.value) || 22 })}
        disabled={fakeMode}
      />

      {!fakeMode && (
        <>
          <label>Credential</label>
          <select
            value={netops.credential_ref ?? ""}
            onChange={(e) => updateNetops(node.id, { credential_ref: e.target.value })}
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
              No credentials unlocked. Use the unlock dialog or add an entry via the
              backend snippet (see <code>samples/README.md</code>).
            </div>
          )}
        </>
      )}

      <label>Tags (comma-separated)</label>
      <input
        value={(netops.tags ?? []).join(", ")}
        onChange={(e) =>
          updateNetops(node.id, {
            tags: e.target.value
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
          })
        }
      />
    </div>
  );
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
        onChange={(v) => updateLink(edge.id, { source_interface: v })}
      />

      <InterfaceField
        label={`${targetName} interface`}
        value={edge.target_interface ?? ""}
        onChange={(v) => updateLink(edge.id, { target_interface: v })}
      />

      <div className="hint">
        Edit the prefix or just bump the number. Changing the device's vendor
        in its node inspector automatically rewrites these names to the new
        OS's convention (unless you've already customized them).
      </div>
    </div>
  );
}

/**
 * Structured interface input — splits the current value into a static prefix
 * (e.g. "GigabitEthernet0/") and a numeric suffix the user can change.
 * Falls back to a single free-text input when the existing value doesn't end
 * in a number.
 */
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
