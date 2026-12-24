import { describe, expect, it } from "vitest";
import { CISCO_7200_PORTS, conventionFor, nextInterfaceName } from "./interfaces";

describe("simulated Cisco 7200 ports", () => {
  it("hands out the six 7200 ports in order", () => {
    const taken: string[] = [];
    for (const port of CISCO_7200_PORTS) {
      expect(nextInterfaceName("cisco_ios", taken, true)).toBe(port);
      taken.push(port);
    }
  });

  it("names a seventh and eighth link apart, past the 7200's ports", () => {
    const taken = [...CISCO_7200_PORTS];
    expect(nextInterfaceName("cisco_ios", taken, true)).toBe("FastEthernet6/0");
    expect(nextInterfaceName("cisco_ios", [...taken, "FastEthernet6/0"], true)).toBe("FastEthernet7/0");
  });

  it("counts short names as taken", () => {
    expect(nextInterfaceName("cisco_ios", ["Fa0/0", "fa1/0"], true)).toBe("FastEthernet1/1");
    expect(conventionFor("cisco_ios", true).parseIndex("Gi3/0")).toBe(5);
    expect(conventionFor("cisco_ios", true).parseIndex("FastEthernet0/1")).toBeNull();
  });

  it("keeps the real Cisco convention for a GNS3 node", () => {
    expect(nextInterfaceName("cisco_ios", [])).toBe("GigabitEthernet0/0");
  });
});
