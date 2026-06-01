from pathlib import Path
from unittest.mock import patch

import pytest

from opennetops_backend import fake_device
from opennetops_backend.creds import CredentialStore
from opennetops_backend.executor import Executor
from opennetops_backend.topology import TopologyStore


def test_show_version_matches_pattern() -> None:
    out = fake_device.run_show("HQ", "show version")
    assert "FakeOS" in out
    assert "HQ" in out


def test_show_route_aliases() -> None:
    out1 = fake_device.run_show("R1", "show ip route")
    out2 = fake_device.run_show("R1", "sh route")
    assert "Gateway of last resort" in out1
    assert "Gateway of last resort" in out2


def test_show_interfaces_brief() -> None:
    out = fake_device.run_show("R1", "show ip int brief")
    assert "eth0" in out and "eth3" in out


def test_unknown_show_command_gives_a_fallback() -> None:
    out = fake_device.run_show("R1", "show widgets")
    assert "no canned output" in out


def test_non_show_command_in_show_mode_rejected() -> None:
    out = fake_device.run_show("R1", "configure terminal")
    assert "Invalid input" in out


def test_apply_config_returns_transcript() -> None:
    out = fake_device.apply_config("R1", ["interface eth1", "no shutdown"])
    assert "configure terminal" in out
    assert "interface eth1" in out
    assert "applied" in out


@pytest.fixture
def fake_only_executor(tmp_path: Path):
    creds = CredentialStore.create(tmp_path / "c.enc", "p")
    topo = TopologyStore()
    topo.load(
        {
            "topology": {
                "nodes": [
                    {
                        "name": "HQ",
                        "netops": {"vendor": "fake", "mgmt_ip": "0.0.0.0"},
                    }
                ]
            }
        }
    )
    return Executor(topo, creds)


async def test_executor_dispatches_fake_without_calling_netmiko(
    fake_only_executor: Executor,
):
    with patch("opennetops_backend.executor.ConnectHandler") as ch:
        results = await fake_only_executor.execute(
            [{"device": "HQ", "mode": "show", "commands": ["show version"]}]
        )
        assert ch.call_count == 0  # netmiko must never be touched for fakes
    [r] = results
    assert r.ok
    assert r.device == "HQ"
    assert "FakeOS" in r.results[0].output


async def test_executor_fake_config_mode(fake_only_executor: Executor):
    results = await fake_only_executor.execute(
        [
            {
                "device": "HQ",
                "mode": "config",
                "commands": ["interface eth1", "no shutdown"],
            }
        ]
    )
    [r] = results
    assert r.ok
    assert "interface eth1" in r.results[0].output


def test_topology_accepts_fake_node_without_credential_ref() -> None:
    topo = TopologyStore()
    n, _ = topo.load(
        {
            "topology": {
                "nodes": [
                    {"name": "Sim1", "netops": {"vendor": "fake", "mgmt_ip": "0.0.0.0"}}
                ]
            }
        }
    )
    assert n == 1
    assert topo.get("Sim1").credential_ref == ""


def test_topology_rejects_real_node_without_credential_ref() -> None:
    topo = TopologyStore()
    n, warnings = topo.load(
        {
            "topology": {
                "nodes": [
                    {"name": "R1", "netops": {"vendor": "cisco_ios", "mgmt_ip": "1.1.1.1"}}
                ]
            }
        }
    )
    # Real devices without a credential_ref are not indexed and produce a
    # structured warning so the UI can surface the problem.
    assert n == 0
    assert any(w.code == "missing_credential" for w in warnings)
