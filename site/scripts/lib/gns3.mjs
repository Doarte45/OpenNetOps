// The GNS3 side of the screenshots: a dedicated demo project on the lab
// server, built from its templates on first use and reused afterwards, and a
// local TCP forward so the app's connect dialog shows localhost instead of the
// lab's address.
//
// Reads gns3ip (host or host:port), gns3username and gns3password from the
// environment, the names the repo's local .env uses.
import { createServer, connect } from "node:net";

export const DEMO_PROJECT = "opennetops-site-demo";

export function gns3Config() {
  const { gns3ip, gns3username, gns3password } = process.env;
  if (!gns3ip) throw new Error("--gns3 needs gns3ip (and gns3username/gns3password) in the environment, e.g. node --env-file=../.env");
  const [host, port = "3080"] = gns3ip.replace(/^https?:\/\//, "").split(":");
  return { host, port: Number(port), username: gns3username ?? "", password: gns3password ?? "" };
}

export function gns3Api({ host, port, username, password }) {
  const auth = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
  return async function api(method, path, body) {
    const res = await fetch(`http://${host}:${port}/v2${path}`, {
      method,
      headers: { authorization: auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`GNS3 ${method} ${path}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
}

/** Forward 127.0.0.1:<localPort> to the GNS3 server. Returns a close function. */
export async function forwardGns3({ host, port }, localPort = 3080) {
  const server = createServer((client) => {
    const upstream = connect(port, host);
    client.pipe(upstream).pipe(client);
    const drop = () => (client.destroy(), upstream.destroy());
    client.on("error", drop);
    upstream.on("error", drop);
  });
  await new Promise((resolve, reject) => server.listen(localPort, "127.0.0.1", resolve).on("error", reject));
  return () => new Promise((resolve) => server.close(resolve));
}

// A small campus: an internet edge, two VyOS cores, an Arista distribution
// switch, an access switch and two VPCS hosts. Mixed vendors show off OS
// detection; only some Nodes run, so the canvas shows stopped ones dimmed.
const NODES = [
  { name: "WAN-R1", template: "Cisco 7200", x: -380, y: -230, run: false },
  { name: "Edge", template: "MikroTik CHR", x: -80, y: -230, run: false },
  { name: "Core1", template: "VyOS", x: -230, y: -50, run: true },
  { name: "Core2", template: "VyOS", x: 70, y: -50, run: true },
  { name: "Dist1", template: "Arista vEOS", x: -80, y: 120, run: false },
  { name: "Access1", template: "Ethernet switch", x: -80, y: 280, run: true },
  { name: "PC1", template: "VPCS", x: -250, y: 400, run: true },
  { name: "PC2", template: "VPCS", x: 90, y: 400, run: true },
];
// [nodeA, adapter, port, nodeB, adapter, port]
const LINKS = [
  ["WAN-R1", 0, 0, "Edge", 0, 0],
  ["Edge", 1, 0, "Core1", 0, 0],
  ["Edge", 2, 0, "Core2", 0, 0],
  ["Core1", 1, 0, "Core2", 1, 0],
  ["Core1", 2, 0, "Dist1", 1, 0],
  ["Core2", 2, 0, "Dist1", 2, 0],
  ["Dist1", 3, 0, "Access1", 0, 1],
  ["Access1", 0, 2, "PC1", 0, 0],
  ["Access1", 0, 3, "PC2", 0, 0],
];
const NOTE = "Campus lab: two cores, one distribution pair";

/** Find or build the demo project, open it, and start the Nodes marked run.
 *  Returns a function that stops them and closes the project again. */
export async function prepareDemoProject(api) {
  let project = (await api("GET", "/projects")).find((p) => p.name === DEMO_PROJECT);
  if (!project) project = await buildDemoProject(api);
  await api("POST", `/projects/${project.project_id}/open`);
  const nodes = await api("GET", `/projects/${project.project_id}/nodes`);
  const toRun = nodes.filter((n) => NODES.find((d) => d.name === n.name)?.run);
  for (const n of toRun) await api("POST", `/projects/${project.project_id}/nodes/${n.node_id}/start`);
  return async () => {
    for (const n of toRun) await api("POST", `/projects/${project.project_id}/nodes/${n.node_id}/stop`).catch(() => {});
    await api("POST", `/projects/${project.project_id}/close`).catch(() => {});
  };
}

async function buildDemoProject(api) {
  const templates = await api("GET", "/templates");
  const project = await api("POST", "/projects", { name: DEMO_PROJECT });
  const id = project.project_id;
  const byName = {};
  for (const d of NODES) {
    const t = templates.find((t) => t.name === d.template);
    if (!t) throw new Error(`The GNS3 server has no "${d.template}" template`);
    const node = await api("POST", `/projects/${id}/templates/${t.template_id}`, { x: d.x, y: d.y, compute_id: "local" });
    byName[d.name] = await api("PUT", `/projects/${id}/nodes/${node.node_id}`, { name: d.name });
  }
  for (const [a, aa, ap, b, ba, bp] of LINKS) {
    await api("POST", `/projects/${id}/links`, {
      nodes: [
        { node_id: byName[a].node_id, adapter_number: aa, port_number: ap },
        { node_id: byName[b].node_id, adapter_number: ba, port_number: bp },
      ],
    });
  }
  const svg = `<svg height="24" width="360"><text font-family="Inter" font-size="14" fill="#a1a1aa">${NOTE}</text></svg>`;
  await api("POST", `/projects/${id}/drawings`, { x: -420, y: 330, svg });
  return project;
}
