import pytest

from opennetops_backend.topology import TopologyStore
from opennetops_backend.vendors import supported_vendors


def _doc(*nodes: dict) -> dict:
    return {"topology": {"nodes": list(nodes)}}


def _codes(warnings) -> list[str]:
    return [w.code for w in warnings]


def test_loads_configured_devices() -> None:
    store = TopologyStore()
    count, warnings = store.load(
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
    assert warnings == []
    dev = store.get("Branch1")
    assert dev.vendor == "vyos"
    assert dev.mgmt_ip == "10.0.0.1"
    assert dev.mgmt_port == 22  # default
    assert dev.credential_ref == "lab-default"
    assert dev.tags == ("edge",)


def test_skips_nodes_without_netops_block() -> None:
    store = TopologyStore()
    count, warnings = store.load(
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
    assert warnings == []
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


def test_duplicate_names_emit_error_and_first_wins() -> None:
    store = TopologyStore()
    count, warnings = store.load(
        _doc(
            {
                "name": "R1",
                "netops": {"vendor": "vyos", "mgmt_ip": "1.1.1.1", "credential_ref": "c"},
            },
            {
                "name": "R1",
                "netops": {"vendor": "vyos", "mgmt_ip": "9.9.9.9", "credential_ref": "c"},
            },
        )
    )
    assert count == 1
    assert store.get("R1").mgmt_ip == "1.1.1.1"
    dups = [w for w in warnings if w.code == "duplicate_name"]
    assert len(dups) == 1
    assert dups[0].severity == "error"
    assert dups[0].node_name == "R1"


def test_get_falls_back_to_case_insensitive_match() -> None:
    store = TopologyStore()
    store.load(
        _doc(
            {
                "name": "Branch1",
                "netops": {"vendor": "vyos", "mgmt_ip": "1.1.1.1", "credential_ref": "c"},
            }
        )
    )
    assert store.get("branch1").name == "Branch1"
    assert store.get("BRANCH1").name == "Branch1"


def test_get_case_insensitive_ambiguity_raises() -> None:
    store = TopologyStore()
    store.load(
        _doc(
            {
                "name": "Edge1",
                "netops": {"vendor": "vyos", "mgmt_ip": "1.1.1.1", "credential_ref": "c"},
            },
            {
                "name": "edge1",
                "netops": {"vendor": "vyos", "mgmt_ip": "2.2.2.2", "credential_ref": "c"},
            },
        )
    )
    # Exact matches still resolve unambiguously.
    assert store.get("Edge1").mgmt_ip == "1.1.1.1"
    assert store.get("edge1").mgmt_ip == "2.2.2.2"
    with pytest.raises(KeyError, match="ambiguous device name"):
        store.get("EDGE1")


def test_get_unknown_name_still_raises() -> None:
    store = TopologyStore()
    store.load(_doc({"name": "R1", "netops": {"vendor": "vyos", "simulated": True}}))
    with pytest.raises(KeyError, match="unknown device"):
        store.get("R2")


@pytest.mark.parametrize(
    ("netops", "indexed", "code"),
    [
        ({"vendor": "cisco_ios", "mgmt_ip": "10.0.0.2"}, False, "missing_credential"),
        ({"vendor": "arista_eos", "simulated": True}, False, "simulation_unsupported"),
        (
            {"vendor": "cisco_ios", "mgmt_ip": "10.0.0.3", "credential_ref": "c", "mgmt_port": "x"},
            True,
            "invalid_mgmt_port",
        ),
        ({"vendor": "made_up", "mgmt_ip": "10.0.0.4", "credential_ref": "c"}, False, "unsupported_vendor"),
        ({"mgmt_ip": "10.0.0.5", "credential_ref": "c"}, False, "missing_vendor"),
        ({"vendor": "cisco_ios", "credential_ref": "c"}, True, "missing_mgmt_ip"),
        ({"vendor": "windows", "mgmt_ip": "10.0.0.6"}, False, "diagram_only"),
    ],
)
def test_validation(netops: dict, indexed: bool, code: str) -> None:
    store = TopologyStore()
    count, warnings = store.load(_doc({"name": "R", "netops": netops}))
    assert count == int(indexed)
    assert code in _codes(warnings)
    assert store.warnings() == warnings
    if not indexed:
        with pytest.raises(KeyError):
            store.get("R")


def test_windows_is_diagram_only_not_unsupported() -> None:
    _, warnings = TopologyStore().load(_doc({"name": "W", "netops": {"vendor": "windows"}}))
    assert [(w.code, w.severity) for w in warnings] == [("diagram_only", "info")]
    assert "windows" in supported_vendors()


def test_lenient_fields_fall_back() -> None:
    store = TopologyStore()
    store.load(
        _doc(
            # Simulated: no credential or address needed, only an info note.
            {"name": "Sim1", "netops": {"vendor": "vyos", "simulated": True}},
            {
                "name": "R3",
                "netops": {"vendor": "cisco_ios", "mgmt_ip": "10.0.0.3", "credential_ref": "c", "mgmt_port": "x"},
            },
            {"name": "R6", "netops": {"vendor": "cisco_ios", "credential_ref": "c"}},
        )
    )
    assert all(w.severity == "info" for w in store.warnings() if w.node_name == "Sim1")
    assert store.get("Sim1").credential_ref == ""
    assert store.get("R3").mgmt_port == 22
    assert store.get("R6").mgmt_ip == ""


def test_console_topology_validation():
    topo = TopologyStore()
    _, warnings = topo.load(
        {
            "topology": {
                "nodes": [
                    {"name": "A", "netops": {"vendor": "vyos", "transport": "console"}},
                    {"name": "B", "netops": {"vendor": "vpcs", "transport": "ssh", "mgmt_ip": "1.2.3.4", "credential_ref": "x"}},
                    # No transport chosen: an OS with no SSH server defaults to its console.
                    {"name": "B2", "netops": {"vendor": "vpcs"}},
                    {"name": "C", "netops": {"vendor": "linux", "transport": "telepathy", "mgmt_ip": "1.1.1.1", "credential_ref": "x"}},
                ]
            }
        }
    )
    codes = {(w.node_name, w.code) for w in warnings}
    assert ("A", "missing_console") in codes
    assert ("A", "missing_credential") in codes  # VyOS always asks for a login
    assert ("A", "missing_mgmt_ip") not in codes  # no mgmt IP needed on console
    assert ("B", "console_only_vendor") in codes
    assert ("B2", "console_only_vendor") not in codes
    assert topo.get("B2").transport == "console"
    assert ("C", "invalid_transport") in codes
    assert topo.get("C").transport == "ssh"
