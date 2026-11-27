import { describe, expect, it } from "vitest";
import { gns3StateFor } from "./gns3Store";

const link = { server_url: "http://10.0.0.5:3080", project_id: "P", project_name: "Lab" };
const clientA = { id: "A" } as any;
const clientB = { id: "B" } as any;

describe("gns3StateFor", () => {
  it("keeps the connection on the first client (initial mount)", () => {
    const next = gns3StateFor(
      { client: null, link: null, status: {}, connectedUrl: link.server_url },
      clientA,
      link,
    );
    expect(next.connectedUrl).toBeUndefined(); // left as is
    expect(next.live).toBe(true);
  });

  it("keeps the connection when only the document changes", () => {
    const next = gns3StateFor(
      { client: clientA, link, status: { n1: "started" }, connectedUrl: link.server_url },
      clientA,
      link,
    );
    expect(next.live).toBe(true);
    expect(next.status).toEqual({ n1: "started" });
  });

  it("drops connectedUrl and live when the sidecar client is replaced", () => {
    const next = gns3StateFor(
      { client: clientA, link, status: {}, connectedUrl: link.server_url },
      clientB,
      link,
    );
    expect(next.client).toBe(clientB);
    expect(next.connectedUrl).toBeNull();
    expect(next.live).toBe(false);
  });
});
