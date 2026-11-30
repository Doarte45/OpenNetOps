from pathlib import Path
from unittest.mock import patch

import pytest

from opennetops_backend import fake_device
from opennetops_backend.creds import CredentialStore
from opennetops_backend.executor import Executor
from opennetops_backend.topology import TopologyStore


@pytest.mark.parametrize(
    ("command", "expected"),
    [
        ("show version", ["FakeOS", "HQ"]),
        ("show ip route", ["Gateway of last resort"]),
        ("sh route", ["Gateway of last resort"]),
        ("show ip int brief", ["eth0", "eth3"]),
        ("show widgets", ["no canned output"]),
        ("configure terminal", ["Invalid input"]),  # not a show command
    ],
)
def test_run_show(command: str, expected: list[str]) -> None:
    out = fake_device.run_show("HQ", command)
    for text in expected:
        assert text in out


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


async def test_executor_answers_fakes_without_netmiko(fake_only_executor: Executor):
    with patch("opennetops_backend.executor.ConnectHandler") as ch:
        show, config = await fake_only_executor.execute(
            [
                {"device": "HQ", "mode": "show", "commands": ["show version"]},
                {"device": "HQ", "mode": "config", "commands": ["interface eth1", "no shutdown"]},
            ]
        )
        assert ch.call_count == 0  # netmiko must never be touched for fakes
    assert show.ok and show.device == "HQ"
    assert "FakeOS" in show.results[0].output
    assert config.ok
    assert "interface eth1" in config.results[0].output
