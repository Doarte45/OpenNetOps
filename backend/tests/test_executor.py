"""Executor tests with netmiko's ConnectHandler monkeypatched out.

We can't reach a real device in unit tests, so we replace ConnectHandler with a
fake that records what it was called with and returns canned output. This
verifies:
  - vendor → device_type translation
  - credential resolution
  - parallel batch execution
  - failure isolation per batch
  - output truncation
"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path

import pytest

from opennetops_backend import executor as ex_mod
from opennetops_backend.creds import Credential, CredentialStore
from opennetops_backend.executor import Executor
from opennetops_backend.topology import TopologyStore


class FakeConn:
    instances: list["FakeConn"] = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.sent: list[str] = []
        self.config_sets: list[list[str]] = []
        FakeConn.instances.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def enable(self):
        pass

    def send_command(self, cmd: str) -> str:
        self.sent.append(cmd)
        if cmd == "BOOM":
            raise RuntimeError("device exploded")
        if cmd == "LONG":
            return "\n".join(f"line {i}" for i in range(1000))
        return f"output of {cmd}"

    def send_config_set(self, cmds: list[str]) -> str:
        self.config_sets.append(cmds)
        return "config applied"

    def disconnect(self):
        pass


@pytest.fixture(autouse=True)
def _patch_netmiko(monkeypatch):
    FakeConn.instances.clear()
    monkeypatch.setattr(ex_mod, "ConnectHandler", FakeConn)
    yield


@pytest.fixture
def setup(tmp_path: Path):
    creds_path = tmp_path / "c.enc"
    creds = CredentialStore.create(creds_path, "pw")
    creds.put("lab", Credential(username="admin", password="pw"))
    creds.put("ena", Credential(username="ad", password="p", enable_password="en"))

    topo = TopologyStore()
    topo.load(
        {
            "topology": {
                "nodes": [
                    {
                        "name": "R1",
                        "netops": {
                            "vendor": "cisco_ios",
                            "mgmt_ip": "10.0.0.1",
                            "credential_ref": "lab",
                        },
                    },
                    {
                        "name": "R2",
                        "netops": {
                            "vendor": "vyos",
                            "mgmt_ip": "10.0.0.2",
                            "credential_ref": "ena",
                        },
                    },
                ]
            }
        }
    )
    return Executor(topo, creds, line_limit=10)


async def test_show_batch_translates_vendor_and_resolves_creds(setup: Executor):
    [result] = await setup.execute(
        [{"device": "R1", "mode": "show", "commands": ["show version"]}]
    )
    assert result.ok
    assert result.device == "R1"
    [r] = result.results
    assert r.command == "show version"
    assert r.output == "output of show version"
    assert FakeConn.instances[0].kwargs["device_type"] == "cisco_ios"
    assert FakeConn.instances[0].kwargs["username"] == "admin"


async def test_unknown_device_returns_failure_not_exception(setup: Executor):
    [result] = await setup.execute(
        [{"device": "GHOST", "mode": "show", "commands": ["x"]}]
    )
    assert not result.ok
    assert "unknown device" in result.error


async def test_one_batch_failure_does_not_break_siblings(setup: Executor):
    results = await setup.execute(
        [
            {"device": "R1", "mode": "show", "commands": ["BOOM"]},
            {"device": "R2", "mode": "show", "commands": ["show interfaces"]},
        ]
    )
    by_device = {r.device: r for r in results}
    assert not by_device["R1"].ok
    assert by_device["R2"].ok


async def test_parallelism(setup: Executor):
    # We can't observe true parallelism with FakeConn instantly returning, but
    # we can ensure all batches dispatch and complete in a reasonable bound.
    started = time.monotonic()
    results = await setup.execute(
        [
            {"device": "R1", "mode": "show", "commands": ["show a"]},
            {"device": "R2", "mode": "show", "commands": ["show b"]},
        ]
    )
    elapsed = time.monotonic() - started
    assert all(r.ok for r in results)
    assert elapsed < 1.0


async def test_output_truncation(setup: Executor):
    [result] = await setup.execute(
        [{"device": "R1", "mode": "show", "commands": ["LONG"]}]
    )
    assert result.ok
    [r] = result.results
    assert r.truncated
    assert "[truncated" in r.output


async def test_config_mode_uses_send_config_set_and_enable(setup: Executor):
    [result] = await setup.execute(
        [
            {
                "device": "R2",
                "mode": "config",
                "commands": ["interface eth0", "no shutdown"],
            }
        ]
    )
    assert result.ok
    # The connection should have been opened with the enable secret present.
    assert FakeConn.instances[0].kwargs.get("secret") == "en"
    assert FakeConn.instances[0].config_sets == [["interface eth0", "no shutdown"]]
