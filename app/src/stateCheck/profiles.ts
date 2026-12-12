/** What a State check runs on each Vendor, and how it reads the answers. */

import type { BatchResult } from "../lib/sidecar";
import { IOS_COMMAND_LIST, parseIos } from "./ios";
import type { DeviceFacts, RawOutput } from "./types";
import { parseVyos, redactSecrets, VYOS_COMMAND_LIST, VYOS_COMMANDS } from "./vyos";

export interface StateProfile {
  /** Display name in messages ("VyOS"). */
  label: string;
  commands: string[];
  parse(raw: RawOutput[]): DeviceFacts;
  /** Mask secrets in the outputs before they are kept anywhere. */
  redact?(b: BatchResult): BatchResult;
}

export const STATE_PROFILES: Record<string, StateProfile> = {
  vyos: {
    label: "VyOS",
    commands: VYOS_COMMAND_LIST,
    parse: parseVyos,
    // The OSPF config carries authentication keys.
    redact: (b) => ({
      ...b,
      results: b.results.map((r) =>
        r.command === VYOS_COMMANDS.config ? { ...r, output: redactSecrets(r.output) } : r,
      ),
    }),
  },
  cisco_ios: {
    label: "Cisco IOS",
    commands: IOS_COMMAND_LIST,
    parse: parseIos,
  },
};

/** "VyOS and Cisco IOS". */
export const SUPPORTED_LABEL = Object.values(STATE_PROFILES)
  .map((p) => p.label)
  .join(" and ");
