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
import threading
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
        self.read_timeouts: list[float | None] = []
        FakeConn.instances.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def enable(self):
        pass

    def send_command(self, cmd: str, read_timeout: float | None = None) -> str:
        self.sent.append(cmd)
        self.read_timeouts.append(read_timeout)
        if cmd == "BOOM":
            raise RuntimeError("device exploded")
        if cmd == "LONG":
            return "\n".join(f"line {i}" for i in range(1000))
        return f"output of {cmd}"

    def send_config_set(self, cmds: list[str], read_timeout: float | None = None) -> str:
        self.config_sets.append(cmds)
        self.read_timeouts.append(read_timeout)
        return "config applied"

    def disconnect(self):
        pass


@pytest.fixture(autouse=True)
def _patch_netmiko(monkeypatch):
    FakeConn.instances.clear()
    monkeypatch.setattr(ex_mod, "ConnectHandler", FakeConn)
    yield


@pytest.fixture
def stores(tmp_path: Path):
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
    return topo, creds


@pytest.fixture
def setup(stores):
    topo, creds = stores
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


async def test_batch_max_lines_overrides_line_limit(setup: Executor):
    [result] = await setup.execute(
        [{"device": "R1", "mode": "show", "commands": ["LONG"], "max_lines": 2000}]
    )
    [r] = result.results
    assert not r.truncated
    assert len(r.output.splitlines()) == 1000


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


async def test_timeouts_are_passed_to_netmiko(setup: Executor):
    await setup.execute(
        [
            {"device": "R1", "mode": "show", "commands": ["show version"]},
            {"device": "R2", "mode": "config", "commands": ["set x"]},
        ]
    )
    for conn in FakeConn.instances:
        assert conn.kwargs["conn_timeout"] == ex_mod.DEFAULT_CONN_TIMEOUT
        assert conn.read_timeouts == [ex_mod.DEFAULT_READ_TIMEOUT]


async def test_hung_connection_hits_backstop_timeout(stores, monkeypatch):
    class SlowConn(FakeConn):
        def send_command(self, cmd, read_timeout=None):
            time.sleep(1.0)  # far past the tiny backstop below
            return "too late"

    monkeypatch.setattr(ex_mod, "ConnectHandler", SlowConn)
    monkeypatch.setattr(ex_mod, "BATCH_TIMEOUT_MARGIN", 0.1)
    topo, creds = stores
    executor = Executor(topo, creds, conn_timeout=0.05, read_timeout=0.05)

    started = time.monotonic()
    [result] = await executor.execute(
        [{"device": "R1", "mode": "show", "commands": ["show version"]}]
    )
    elapsed = time.monotonic() - started
    assert not result.ok
    assert "timed out" in result.error
    assert elapsed < 0.9  # returned before the hung thread's sleep finished


async def test_backstop_timeout_does_not_break_siblings(stores, monkeypatch):
    class SlowOnR1(FakeConn):
        def send_command(self, cmd, read_timeout=None):
            if self.kwargs["host"] == "10.0.0.1":
                time.sleep(1.0)
            return super().send_command(cmd, read_timeout)

    monkeypatch.setattr(ex_mod, "ConnectHandler", SlowOnR1)
    monkeypatch.setattr(ex_mod, "BATCH_TIMEOUT_MARGIN", 0.1)
    topo, creds = stores
    executor = Executor(topo, creds, conn_timeout=0.05, read_timeout=0.05)

    results = await executor.execute(
        [
            {"device": "R1", "mode": "show", "commands": ["show a"]},
            {"device": "R2", "mode": "show", "commands": ["show b"]},
        ]
    )
    by_device = {r.device: r for r in results}
    assert not by_device["R1"].ok
    assert "timed out" in by_device["R1"].error
    assert by_device["R2"].ok


async def test_same_device_batches_are_serialized(stores, monkeypatch):
    active: dict[str, int] = {}
    peaks: dict[str, int] = {}
    guard = threading.Lock()

    class TrackingConn(FakeConn):
        def __enter__(self):
            host = self.kwargs["host"]
            with guard:
                active[host] = active.get(host, 0) + 1
                peaks[host] = max(peaks.get(host, 0), active[host])
            return self

        def __exit__(self, *exc):
            with guard:
                active[self.kwargs["host"]] -= 1
            return False

        def send_command(self, cmd, read_timeout=None):
            time.sleep(0.05)  # hold the session open so overlap would show
            return super().send_command(cmd, read_timeout)

        def send_config_set(self, cmds, read_timeout=None):
            time.sleep(0.05)
            return super().send_config_set(cmds, read_timeout)

    monkeypatch.setattr(ex_mod, "ConnectHandler", TrackingConn)
    topo, creds = stores
    executor = Executor(topo, creds)

    results = await executor.execute(
        [
            {"device": "R1", "mode": "show", "commands": ["show a"]},
            {"device": "R1", "mode": "config", "commands": ["set b"]},
            {"device": "R2", "mode": "show", "commands": ["show c"]},
        ]
    )
    assert all(r.ok for r in results)
    # Two R1 batches must never overlap; both R1 sessions did happen.
    assert peaks["10.0.0.1"] == 1
    assert sum(1 for c in FakeConn.instances if c.kwargs["host"] == "10.0.0.1") == 2


# ---- console transport ------------------------------------------------------


def _console_topology(credential_ref: str = "") -> TopologyStore:
    topo = TopologyStore()
    count, warnings = topo.load(
        {
            "topology": {
                "nodes": [
                    {
                        "name": "C1",
                        "netops": {
                            "vendor": "vyos",
                            "mgmt_ip": "",
                            "transport": "console",
                            "console_host": "10.0.0.5",
                            "console_port": 5000,
                            "credential_ref": credential_ref,
                        },
                    },
                    {
                        "name": "PC1",
                        "netops": {
                            "vendor": "vpcs",
                            "transport": "console",
                            "console_host": "10.0.0.5",
                            "console_port": 5006,
                        },
                    },
                ]
            }
        }
    )
    assert count == 2
    return topo


async def test_console_device_goes_through_open_console(stores, monkeypatch):
    _, creds = stores
    calls: list[dict] = []

    def fake_open_console(**kwargs):
        calls.append(kwargs)
        return FakeConn()

    monkeypatch.setattr(ex_mod.console_module, "open_console", fake_open_console)
    ex = Executor(_console_topology("lab"), creds)
    r1, r2 = await ex.execute(
        [
            {"device": "C1", "mode": "show", "commands": ["show version"]},
            {"device": "PC1", "mode": "show", "commands": ["show ip"]},
        ]
    )
    assert r1.ok and r2.ok
    by_port = {c["port"]: c for c in calls}
    assert by_port[5000]["host"] == "10.0.0.5"
    assert by_port[5000]["vendor"] == "vyos"
    assert (by_port[5000]["username"], by_port[5000]["password"]) == ("admin", "pw")
    # No credential on the VPCS node: it runs without one.
    assert by_port[5006]["username"] is None
    assert by_port[5006]["vendor"] == "vpcs"


async def test_console_login_os_without_credential_fails_fast(stores, monkeypatch):
    _, creds = stores

    def fake_open_console(**kwargs):
        raise AssertionError("should not connect without a credential")

    monkeypatch.setattr(ex_mod.console_module, "open_console", fake_open_console)
    ex = Executor(_console_topology(""), creds)
    (r,) = await ex.execute([{"device": "C1", "mode": "show", "commands": ["show version"]}])
    assert not r.ok
    assert "vyos consoles always ask for a login" in r.error
    assert "inspector" in r.error


def test_console_topology_validation():
    topo = TopologyStore()
    _, warnings = topo.load(
        {
            "topology": {
                "nodes": [
                    {"name": "A", "netops": {"vendor": "vyos", "transport": "console"}},
                    {"name": "B", "netops": {"vendor": "vpcs", "mgmt_ip": "1.2.3.4", "credential_ref": "x"}},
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
    assert ("C", "invalid_transport") in codes
    assert topo.get("C").transport == "ssh"


async def test_timed_out_session_keeps_device_lock_until_worker_finishes(stores, monkeypatch):
    """A batch that hits the backstop returns early, but its worker thread is
    still in the session: the next batch on that device must wait for it."""
    spans: list[tuple[str, float, float]] = []
    guard = threading.Lock()

    class SpanConn(FakeConn):
        def send_command(self, cmd, read_timeout=None):
            started = time.monotonic()
            time.sleep(0.4 if cmd == "slow" else 0.01)
            with guard:
                spans.append((cmd, started, time.monotonic()))
            return super().send_command(cmd, read_timeout)

    monkeypatch.setattr(ex_mod, "ConnectHandler", SpanConn)
    monkeypatch.setattr(ex_mod, "BATCH_TIMEOUT_MARGIN", 0.05)
    topo, creds = stores
    executor = Executor(topo, creds, conn_timeout=0.05, read_timeout=0.05)

    [first] = await executor.execute([{"device": "R1", "commands": ["slow"]}])
    assert not first.ok and "timed out" in first.error
    assert executor._lock_for("R1").locked()  # worker still running

    # A request while the abandoned session runs doesn't overlap it, and
    # doesn't hang either: it gives up within its own time budget.
    started = time.monotonic()
    [busy] = await executor.execute([{"device": "R1", "commands": ["fast"]}])
    assert not busy.ok and "still busy" in busy.error
    assert time.monotonic() - started < 0.35
    assert [c for c, _, _ in spans] == []  # nothing ran alongside "slow"

    # Once the worker ends the device is free again.
    while executor._lock_for("R1").locked():
        await asyncio.sleep(0.02)
    [second] = await executor.execute([{"device": "R1", "commands": ["fast"]}])
    assert second.ok
    by_cmd = {c: (s, e) for c, s, e in spans}
    assert by_cmd["fast"][0] >= by_cmd["slow"][1]
    assert not executor._lock_for("R1").locked()


async def test_run_exclusive_releases_on_worker_error(stores):
    topo, creds = stores
    executor = Executor(topo, creds)

    def boom():
        raise RuntimeError("worker failed")

    with pytest.raises(RuntimeError, match="worker failed"):
        await executor.run_exclusive("R1", boom, 5)
    assert not executor._lock_for("R1").locked()
    assert await executor.run_exclusive("R1", lambda: 42, 5) == 42


async def test_set_creds_keeps_device_locks(stores, tmp_path: Path):
    topo, creds = stores
    executor = Executor(topo, creds)
    lock = executor._lock_for("R1")
    other = CredentialStore.create(tmp_path / "other.enc", "pw")
    other.put("lab", Credential(username="someone", password="else"))
    executor.set_creds(other)
    assert executor._lock_for("R1") is lock
    [r] = await executor.execute([{"device": "R1", "commands": ["show version"]}])
    assert r.ok
    assert FakeConn.instances[-1].kwargs["username"] == "someone"
