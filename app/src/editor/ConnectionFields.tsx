import type { NetopsConfig } from "./topologyStore";
import { consoleLoginRequired } from "./readiness";
import { useCredentialRefs } from "./credentialRefsStore";
import { CONSOLE_ONLY_VENDORS, effectiveTransport, isAutomatable } from "../lib/hosts";
import { simulationRefusal } from "../lib/simulation";
import { Select } from "../ui/Select";

/** The inspector's Connection section: whether the Device is simulated, how
 *  commands reach it, or why none are needed (simulated) or possible yet (a
 *  diagram-only OS). */
export function ConnectionFields({
  netops,
  gns3Linked,
  credentialRefs,
  setNetops,
  setTemplateField,
}: {
  netops: NetopsConfig;
  gns3Linked: boolean;
  credentialRefs: string[];
  setNetops(patch: Partial<NetopsConfig>): void;
  setTemplateField(field: "vendor" | "credential_ref", value: string): void;
}) {
  const knownCredentialRefs = useCredentialRefs((s) => s.known);
  const transport = effectiveTransport(netops);

  // A node that lives in GNS3 is the real thing: simulating it would leave
  // the GNS3 node behind with nothing driving it.
  const refusal = simulationRefusal(netops.vendor, gns3Linked);
  const toggle = (
    <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 400 }}>
      <input
        type="checkbox"
        checked={!!netops.simulated}
        disabled={!netops.simulated && !!refusal}
        onChange={(e) => setNetops({ simulated: e.target.checked || undefined })}
      />
      Simulated
    </label>
  );

  if (netops.simulated) {
    return (
      <>
        <div className="inspector-section">Connection</div>
        {toggle}
        <div className="hint">
          The Simulator answers its commands from its stored configuration and the links, so no
          address or credential is needed.
        </div>
      </>
    );
  }


  const mgmtIp = (
    <div>
      <label>Management IP</label>
      <input
        value={netops.mgmt_ip ?? ""}
        onChange={(e) => setNetops({ mgmt_ip: e.target.value })}
        placeholder="10.0.0.1"
      />
    </div>
  );

  if (!isAutomatable(netops.vendor)) {
    // Kept for the diagram; transport and credential return once the OS can
    // be automated.
    return (
      <>
        <div className="hint">
          Commands can't be run on this OS yet — it is shown on the diagram only.
        </div>
        {mgmtIp}
      </>
    );
  }

  return (
    <>
      <div className="inspector-section">Connection</div>
      {toggle}
      {refusal && <div className="hint">Can't be simulated: {refusal}.</div>}
      <label className="first">Connect via</label>
      <Select
        value={transport}
        onChange={(v) => setNetops({ transport: v })}
        ariaLabel="Connect via"
        items={[
          { value: "console", label: "Console (telnet)" },
          { value: "ssh", label: "SSH to management IP", disabled: CONSOLE_ONLY_VENDORS.includes(netops.vendor) },
        ]}
      />
      {transport === "console" ? (
        <div className="field-grid">
          <div>
            <label>Console host</label>
            <input
              value={netops.console_host ?? ""}
              onChange={(e) => setNetops({ console_host: e.target.value })}
              placeholder="GNS3 server address"
            />
          </div>
          <div>
            <label>Port</label>
            <input
              type="number"
              value={netops.console_port ?? ""}
              onChange={(e) => setNetops({ console_port: Number(e.target.value) || undefined })}
              placeholder="5000"
            />
          </div>
        </div>
      ) : (
        <div className="field-grid">
          {mgmtIp}
          <div>
            <label>Port</label>
            <input
              type="number"
              value={netops.mgmt_port ?? 22}
              onChange={(e) => setNetops({ mgmt_port: Number(e.target.value) || 22 })}
            />
          </div>
        </div>
      )}
      {gns3Linked && transport === "ssh" && (
        <div className="hint">
          SSH needs the device to have a reachable management address. Switch back to
          console any time.
        </div>
      )}
      <label>Credential</label>
      <Select
        value={netops.credential_ref ?? ""}
        onChange={(v) => setTemplateField("credential_ref", v)}
        ariaLabel="Credential"
        items={[
          {
            value: "",
            label:
              transport === "console" && !consoleLoginRequired(netops.vendor)
                ? "(none — console has no login)"
                : "(none)",
          },
          // Assigned, but not in the list: the vault is locked, or the
          // credential was deleted. Show it rather than "(none)".
          ...(netops.credential_ref && !credentialRefs.includes(netops.credential_ref)
            ? [
                {
                  value: netops.credential_ref,
                  label: netops.credential_ref,
                  hint: knownCredentialRefs ? "not in vault" : "vault locked",
                },
              ]
            : []),
          ...credentialRefs.map((ref) => ({ value: ref, label: ref })),
        ]}
      />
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
  );
}
