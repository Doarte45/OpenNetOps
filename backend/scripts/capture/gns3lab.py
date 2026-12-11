"""A throwaway GNS3 lab for capturing real device output: create a project,
add nodes from templates, link them, start them, open their consoles, and
delete the project afterwards.

Credentials come from the main checkout's gitignored `.env` (`gns3ip`,
`gns3username`, `gns3password`, `vyosuser`, `vyospassword`); see gns3.md
there. If the server is unreachable or a node refuses those credentials,
stop and tell the user rather than troubleshooting.
"""

from __future__ import annotations

import os
import re
import subprocess
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator, Optional

import httpx

REPO = Path(__file__).resolve().parents[3]


def _env_candidates() -> list[Path]:
    """This checkout's .env, then the main checkout's (a worktree has none)."""
    out = [REPO / ".env"]
    try:
        common = subprocess.run(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
            cwd=REPO, capture_output=True, text=True, check=True,
        ).stdout.strip()
        out.append(Path(common).parent / ".env")
    except (OSError, subprocess.CalledProcessError):
        pass
    return out


class LabError(Exception):
    """The lab can't be used: tell the user, don't troubleshoot."""


def load_env() -> dict[str, str]:
    """`.env` values, from OPENNETOPS_ENV or the first candidate that exists."""
    paths = [Path(os.environ["OPENNETOPS_ENV"])] if "OPENNETOPS_ENV" in os.environ else _env_candidates()
    for path in paths:
        if path.is_file():
            env: dict[str, str] = {}
            for line in path.read_text().splitlines():
                key, eq, value = line.partition("=")
                if eq and key.strip() and not key.lstrip().startswith("#"):
                    env[key.strip()] = value.strip().strip("'\"")
            return env
    raise LabError("no .env with the GNS3 login found (set OPENNETOPS_ENV to its path)")


def _server(raw: str) -> tuple[str, str]:
    """(base URL, console host) from `gns3ip`, which may carry a scheme or port."""
    host = raw.removeprefix("http://").removeprefix("https://").rstrip("/")
    console_host = host.split(":")[0]
    return f"http://{host if ':' in host else host + ':3080'}/v2", console_host


@dataclass
class Node:
    name: str
    node_id: str
    console: int


@dataclass
class Lab:
    client: httpx.Client
    console_host: str
    project_id: str
    nodes: dict[str, Node] = field(default_factory=dict)

    def _post(self, path: str, body: Optional[dict] = None) -> Any:
        r = self.client.post(path, json=body or {})
        if r.status_code >= 400:
            raise LabError(f"GNS3 {path}: {r.status_code} {r.text[:300]}")
        return r.json() if r.content else None

    def add(self, name: str, template: str, x: int = 0, y: int = 0) -> Node:
        tid = template_id(self.client, template)
        data = self._post(
            f"/projects/{self.project_id}/templates/{tid}",
            {"x": x, "y": y, "compute_id": "local"},
        )
        node_id = data["node_id"]
        r = self.client.put(f"/projects/{self.project_id}/nodes/{node_id}", json={"name": name})
        if r.status_code >= 400:
            raise LabError(f"rename {name}: {r.text[:300]}")
        node = Node(name, node_id, r.json()["console"])
        self.nodes[name] = node
        return node

    def add_cloud(self, name: str = "MGMT", interface: str = "br-lab") -> Node:
        """A Cloud on the server's lab bridge: a VyOS NIC linked to it gets a
        management address by DHCP, reachable over SSH from the dev machine."""
        data = self._post(
            f"/projects/{self.project_id}/nodes",
            {
                "name": name,
                "node_type": "cloud",
                "compute_id": "local",
                "properties": {
                    "ports_mapping": [
                        {"interface": interface, "name": interface, "port_number": 0, "type": "ethernet"}
                    ]
                },
            },
        )
        node = Node(name, data["node_id"], 0)
        self.nodes[name] = node
        return node

    def link(self, a: str, a_port: int, b: str, b_port: int) -> None:
        """Link adapter `a_port` of `a` (eth<a_port> on VyOS) to `b`'s."""
        ends = [
            {"node_id": self.nodes[n].node_id, "adapter_number": p, "port_number": 0}
            for n, p in ((a, a_port), (b, b_port))
        ]
        self._post(f"/projects/{self.project_id}/links", {"nodes": ends})

    def start_all(self) -> None:
        self._post(f"/projects/{self.project_id}/nodes/start")


def template_id(client: httpx.Client, name: str) -> str:
    r = client.get("/templates")
    r.raise_for_status()
    for t in r.json():
        if t["name"] == name:
            return t["template_id"]
    raise LabError(f"the GNS3 server has no template named {name!r}")


@contextmanager
def lab(prefix: str = "onops-capture") -> Iterator[Lab]:
    """A new GNS3 project, deleted on exit whatever happens."""
    env = load_env()
    try:
        base, console_host = _server(env["gns3ip"])
        auth = (env["gns3username"], env["gns3password"])
    except KeyError as e:
        raise LabError(f".env lacks {e.args[0]}") from None
    with httpx.Client(base_url=base, auth=auth, timeout=60) as client:
        try:
            client.get("/version").raise_for_status()
        except httpx.HTTPError as e:
            raise LabError(f"GNS3 server unreachable: {e}") from None
        name = f"{prefix}-{uuid.uuid4().hex[:8]}"
        r = client.post("/projects", json={"name": name})
        if r.status_code >= 400:
            raise LabError(f"create project: {r.text[:300]}")
        lab_ = Lab(client, console_host, r.json()["project_id"])
        try:
            yield lab_
        finally:
            try:
                client.post(f"/projects/{lab_.project_id}/nodes/stop")
            finally:
                client.delete(f"/projects/{lab_.project_id}")


def vyos_login(env: dict[str, str]) -> tuple[str, str]:
    return env.get("vyosuser") or "vyos", env.get("vyospassword") or "vyos"


def open_vyos(lab_: Lab, name: str, boot_deadline: float = 300) -> Any:
    """A netmiko VyOS connection on a node's console, once it has booted."""
    from netmiko import ConnectHandler

    from opennetops_backend.console import ConsoleLoginError, open_console

    user, password = vyos_login(load_env())
    end = time.monotonic() + boot_deadline
    while True:
        try:
            conn = open_console(
                lab_.console_host, lab_.nodes[name].console, "vyos", user, password, None, 20, ConnectHandler
            )
            conn.send_command_timing("set terminal length 0", read_timeout=20)
            conn.send_command_timing("set terminal width 0", read_timeout=20)
            return conn
        except ConsoleLoginError as e:
            if "rejected" in str(e):
                raise LabError(f"{name} refused the .env VyOS login") from None
            if time.monotonic() > end:
                raise LabError(f"{name} never reached a prompt: {e}") from None
            time.sleep(10)


def mgmt_address(conn: Any, iface: str = "eth3", deadline: float = 90) -> str:
    """Put `iface` on DHCP (it must be linked to `add_cloud`), turn SSH on,
    and return the address it gets. This changes the configuration, so use it
    only on a node whose `show` output isn't being captured."""
    conn.config_mode()
    conn.send_command_timing(f"set interfaces ethernet {iface} address dhcp", read_timeout=30)
    conn.send_command_timing("set service ssh", read_timeout=30)
    conn.send_command_timing("commit", read_timeout=60)
    conn.exit_config_mode()
    end = time.monotonic() + deadline
    while time.monotonic() < end:
        out = conn.send_command_timing(f"ip -4 -br addr show {iface}", read_timeout=20)
        m = re.search(r"(\d+\.\d+\.\d+\.\d+)/\d+", out)
        if m:
            return m.group(1)
        time.sleep(5)
    raise LabError(f"{iface} got no DHCP address from the lab bridge")


def ssh_vyos(address: str) -> Any:
    from netmiko import ConnectHandler

    user, password = vyos_login(load_env())
    return ConnectHandler(device_type="vyos", host=address, username=user, password=password, conn_timeout=30)
