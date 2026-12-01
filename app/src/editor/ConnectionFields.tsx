import type { NetopsConfig } from "./topologyStore";
import { consoleLoginRequired } from "./readiness";
import { useCredentialRefs } from "./credentialRefsStore";
import { isAutomatable } from "../lib/hosts";

/** The inspector's Connection section: how commands reach a Device, or why
 *  none are needed (Simulated) or possible yet (a diagram-only OS). */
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
  const transport = netops.transport ?? "ssh";

  if (netops.vendor === "fake") {
    return (
      <div className="hint">
        Simulated — commands are answered locally, so no address or credential is needed.
      </div>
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
      <label className="first">Connect via</label>
      <select
        value={transport}
        onChange={(e) => setNetops({ transport: e.target.value as "ssh" | "console" })}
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
  );
}
