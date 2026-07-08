import pytest

from opennetops_backend.topology import TopologyStore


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
    store.load(_doc({"name": "R1", "netops": {"vendor": "fake"}}))
    with pytest.raises(KeyError, match="unknown device"):
        store.get("R2")


def test_missing_credential_on_real_vendor_is_error() -> None:
    store = TopologyStore()
    count, warnings = store.load(
        _doc(
            {
                "name": "R2",
                "netops": {"vendor": "cisco_ios", "mgmt_ip": "10.0.0.2"},
            }
        )
    )
    assert count == 0
    assert "missing_credential" in _codes(warnings)
    with pytest.raises(KeyError):
        store.get("R2")


def test_fake_vendor_does_not_require_credential_or_ip() -> None:
    store = TopologyStore()
    count, warnings = store.load(
        _doc({"name": "Sim1", "netops": {"vendor": "fake"}})
    )
    assert count == 1
    # only the informational fake_device note, no errors/warnings
    assert all(w.severity == "info" for w in warnings)
    assert "fake_device" in _codes(warnings)


def test_malformed_mgmt_port_warns_and_falls_back() -> None:
    store = TopologyStore()
    count, warnings = store.load(
        _doc(
            {
                "name": "R3",
                "netops": {
                    "vendor": "cisco_ios",
                    "mgmt_ip": "10.0.0.3",
                    "credential_ref": "c",
                    "mgmt_port": "twenty-two",
                },
            }
        )
    )
    assert count == 1
    assert store.get("R3").mgmt_port == 22
    assert "invalid_mgmt_port" in _codes(warnings)


def test_unknown_vendor_is_error() -> None:
    store = TopologyStore()
    count, warnings = store.load(
        _doc(
            {
                "name": "R4",
                "netops": {
                    "vendor": "totally_made_up",
                    "mgmt_ip": "10.0.0.4",
                    "credential_ref": "c",
                },
            }
        )
    )
    assert count == 0
    assert "unsupported_vendor" in _codes(warnings)


def test_missing_vendor_is_error() -> None:
    store = TopologyStore()
    count, warnings = store.load(
        _doc(
            {
                "name": "R5",
                "netops": {"mgmt_ip": "10.0.0.5", "credential_ref": "c"},
            }
        )
    )
    assert count == 0
    assert "missing_vendor" in _codes(warnings)


def test_missing_mgmt_ip_on_real_vendor_warns_but_indexes() -> None:
    store = TopologyStore()
    count, warnings = store.load(
        _doc(
            {
                "name": "R6",
                "netops": {"vendor": "cisco_ios", "credential_ref": "c"},
            }
        )
    )
    assert count == 1
    assert "missing_mgmt_ip" in _codes(warnings)
    assert store.get("R6").mgmt_ip == ""


def test_warnings_accessor_returns_last_load_results() -> None:
    store = TopologyStore()
    store.load(_doc({"name": "X", "netops": {"vendor": "fake"}}))
    assert any(w.code == "fake_device" for w in store.warnings())
