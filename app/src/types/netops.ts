/** The `netops` block of a Device's Node in the `.onops` file. */

export type Transport = "ssh" | "console";

export interface NetopsConfig {
  vendor: string;
  mgmt_ip: string;
  mgmt_port?: number;
  credential_ref?: string;
  tags?: string[];
  /** When absent: "console" for an OS with no SSH server, else "ssh" (see effectiveTransport). */
  transport?: Transport;
  console_host?: string;
  console_port?: number;
  /** A Simulated device: the Simulator answers its commands. */
  simulated?: boolean;
  /** A Simulated device's configuration, in its Vendor's own commands. */
  sim_config?: string[];
}
