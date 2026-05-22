import pytest

from opennetops_backend.topology import TopologyStore


def _doc(*nodes: dict) -> dict:
    return {"topology": {"nodes": list(nodes)}}


def test_loads_configured_devices() -> None:
    store = TopologyStore()
    count = store.load(
        _doc(
            {
                "name": "Branch1",
                "netops": {
                    "vendor": "vyos",
                    "mgmt_ip": "10.0.0.1",
                    "credential_ref": "lab-default",
                    "tags": ["edge"],
                },
            }
        )
    )
    assert count == 1
    dev = store.get("Branch1")
    assert dev.vendor == "vyos"
    assert dev.mgmt_ip == "10.0.0.1"
    assert dev.mgmt_port == 22  # default
    assert dev.credential_ref == "lab-default"
    assert dev.tags == ("edge",)


def test_skips_nodes_without_netops_block() -> None:
    store = TopologyStore()
    count = store.load(
        _doc(
            {"name": "PC1"},  # canvas-only node, no ops config
            {
                "name": "Switch1",
                "netops": {
                    "vendor": "cisco_ios",
                    "mgmt_ip": "10.0.0.2",
                    "credential_ref": "lab",
                },
            },
        )
    )
    assert count == 1
    with pytest.raises(KeyError):
        store.get("PC1")
    assert store.get("Switch1").vendor == "cisco_ios"


def test_load_replaces_previous_state() -> None:
    store = TopologyStore()
    store.load(
        _doc(
            {
                "name": "A",
                "netops": {"vendor": "vyos", "mgmt_ip": "1.1.1.1", "credential_ref": "c"},
            }
        )
    )
    store.load(
        _doc(
            {
                "name": "B",
                "netops": {"vendor": "vyos", "mgmt_ip": "2.2.2.2", "credential_ref": "c"},
            }
        )
    )
    assert [d.name for d in store.list()] == ["B"]
