import { beforeEach, describe, expect, it } from "vitest";
import { useTerminalDock } from "./terminalDock";

describe("terminal dock store", () => {
  beforeEach(() => useTerminalDock.setState({ open: false, tabs: [], activeId: null, topologyPath: "/a.onops", loadSeq: 1 }));

  it("opens one tab per Device and switches to an existing one", () => {
    const s = useTerminalDock.getState();
    s.openDevice("R1");
    s.openDevice("R2");
    s.openDevice("R1");
    const { tabs, activeId, open } = useTerminalDock.getState();
    expect(open).toBe(true);
    expect(tabs.map((t) => t.device)).toEqual(["R1", "R2"]);
    expect(activeId).toBe(tabs[0].id);
    expect(tabs[0].topologyPath).toBe("/a.onops");
  });

  it("activates the neighbour when the active tab closes", () => {
    const s = useTerminalDock.getState();
    s.openDevice("R1");
    s.openDevice("R2");
    s.openDevice("R3");
    const [, r2, r3] = useTerminalDock.getState().tabs;
    s.activate(r2.id);
    s.closeTab(r2.id);
    expect(useTerminalDock.getState().activeId).toBe(r3.id);
  });

  it("restamps open tabs when the Topology gets a new path", () => {
    const s = useTerminalDock.getState();
    s.openDevice("R1");
    s.setTopology("/b.onops", 1);
    expect(useTerminalDock.getState().tabs[0].topologyPath).toBe("/b.onops");
  });
});
