"""Bulk start/stop/reload of GNS3 nodes through /gns3/nodes/action."""

from __future__ import annotations

import asyncio

import httpx

from .test_gns3 import AUTH, _api_client

NODES = [
    {"node_id": "n1", "name": "R1", "status": "stopped"},
    {"node_id": "n2", "name": "R2", "status": "stopped"},
    {"node_id": "n3", "name": "R3", "status": "stopped"},
]


def _server(fail: set[str], calls: list[str]):
    def handler(req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path == "/v2/version":
            return httpx.Response(200, json={"version": "2.2.61"})
        if path == "/v2/projects":
            return httpx.Response(200, json=[])
        if path == "/v2/projects/P/nodes" and req.method == "GET":
            return httpx.Response(200, json=NODES)
        calls.append(f"{req.method} {path}")
        node_id = path.split("/")[5]
        if node_id in fail:
            return httpx.Response(409, json={"message": "QEMU image missing"})
        return httpx.Response(200, json={})

    return handler


def test_start_selected_nodes_reports_each_failure(monkeypatch):
    calls: list[str] = []
    c = _api_client(monkeypatch, _server({"n2"}, calls))
    assert c.post("/gns3/connect", headers=AUTH, json={"url": "10.0.0.5"}).status_code == 200

    r = c.post(
        "/gns3/nodes/action",
        headers=AUTH,
        json={"project_id": "P", "action": "start", "node_ids": ["n1", "n2", "n3"]},
    )

    assert r.status_code == 200
    body = r.json()
    assert sorted(calls) == [f"POST /v2/projects/P/nodes/{n}/start" for n in ("n1", "n2", "n3")]
    assert [f["node_id"] for f in body["failures"]] == ["n2"]
    assert "QEMU image missing" in body["failures"][0]["error"]
    assert [n["node_id"] for n in body["nodes"]] == ["n1", "n2", "n3"]


async def test_starts_run_at_most_two_at_a_time():
    from opennetops_backend.gns3_power import act_on_nodes

    running = 0
    peak = 0

    class Client:
        async def node_action(self, project_id: str, node_id: str, action: str) -> None:
            nonlocal running, peak
            running += 1
            peak = max(peak, running)
            await asyncio.sleep(0.01)
            running -= 1

    assert await act_on_nodes(Client(), "P", [f"n{i}" for i in range(6)], "start") == []
    assert peak == 2
