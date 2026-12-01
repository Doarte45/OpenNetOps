"""Netmiko execution layer.

The agent emits batches of `{device, mode, commands[]}`. We run all batches
concurrently using asyncio with a bounded thread pool — netmiko is synchronous,
so each batch occupies one worker thread for the duration of its SSH session.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Literal, Optional, TypeVar

from . import console as console_module
from . import fake_device, sim
from .creds import Credential, CredentialStore
from .topology import Device, TopologyStore
from .vendors import CONSOLE_LOGIN_OPTIONAL_VENDORS, device_type_for

# netmiko is heavy (paramiko + cryptography native libs); importing it here would
# stall sidecar startup. Load it lazily on first real connection instead. Kept as a
# module-level name so tests can monkeypatch `executor.ConnectHandler`.
ConnectHandler = None  # populated on first real use; tests override this


def _connect_handler():
    """Return the netmiko ConnectHandler, importing it lazily and honoring patches."""
    global ConnectHandler
    if ConnectHandler is None:
        from netmiko import ConnectHandler as _CH

        ConnectHandler = _CH
    return ConnectHandler


Mode = Literal["show", "config"]
T = TypeVar("T")


class DeviceBusyError(Exception):
    """The device's lock wasn't free within the request's time budget."""


def console_login_error(device: Device) -> Optional[str]:
    """Why a console device can't be reached without a credential, or None.

    Most console images always ask for a login, so connecting without a
    credential would only hit the login prompt; fail fast instead.
    """
    if (
        not device.credential_ref
        and device.transport == "console"
        and device.vendor not in CONSOLE_LOGIN_OPTIONAL_VENDORS
    ):
        return (
            f"no credential assigned — {device.vendor} consoles always ask for a "
            "login. Pick a credential for this device in the inspector."
        )
    return None

DEFAULT_MAX_PARALLEL = 10
DEFAULT_OUTPUT_LINE_LIMIT = 500
DEFAULT_CONN_TIMEOUT = 10  # seconds, TCP/SSH establishment
DEFAULT_READ_TIMEOUT = 30  # seconds, per command
BATCH_TIMEOUT_MARGIN = 10  # slack on the overall asyncio backstop


@dataclass
class CommandResult:
    command: str
    output: str
    truncated: bool
    duration_ms: int


@dataclass
class BatchResult:
    device: str
    mode: Mode
    ok: bool
    error: Optional[str] = None
    results: list[CommandResult] = field(default_factory=list)
    # A Simulated device's new stored configuration, after a commit changed
    # it; the app writes it back to the Node so it is saved.
    sim_config: Optional[list[str]] = None


def _truncate(text: str, line_limit: int) -> tuple[str, bool]:
    lines = text.splitlines()
    if len(lines) <= line_limit:
        return text, False
    head = "\n".join(lines[:line_limit])
    return f"{head}\n... [truncated {len(lines) - line_limit} lines]", True


def open_connection(
    device: Device,
    username: Optional[str],
    password: Optional[str],
    enable_password: Optional[str],
    conn_timeout: float,
):
    """Open a netmiko connection over the device's transport (SSH or console)."""
    if device.transport == "console":
        conn = console_module.open_console(
            host=device.console_host,
            port=device.console_port,
            vendor=device.vendor,
            username=username,
            password=password,
            secret=enable_password,
            conn_timeout=conn_timeout,
            connect_handler=_connect_handler(),
        )
        # A console can land at a user-mode prompt (IOS ">"); try to reach
        # privileged mode even without an enable secret — on lab images that
        # usually just works, and failure leaves us where we were.
        if not enable_password and device.vendor.startswith(("cisco_", "arista_")):
            try:
                if not conn.check_enable_mode():
                    conn.enable()
            except Exception:
                pass
        return conn
    conn_params = {
        "device_type": device_type_for(device.vendor),
        "host": device.mgmt_ip,
        "port": device.mgmt_port,
        "username": username,
        "password": password,
        "conn_timeout": conn_timeout,
    }
    if enable_password:
        conn_params["secret"] = enable_password
    return _connect_handler()(**conn_params)


def _run_batch_sync(
    device: Device,
    mode: Mode,
    commands: list[str],
    username: Optional[str],
    password: Optional[str],
    enable_password: Optional[str],
    line_limit: int,
    conn_timeout: float,
    read_timeout: float,
) -> BatchResult:
    results: list[CommandResult] = []
    try:
        with open_connection(
            device, username, password, enable_password, conn_timeout
        ) as conn:
            if enable_password:
                conn.enable()
            _run_commands(
                mode,
                commands,
                line_limit,
                lambda cmds: conn.send_config_set(cmds, read_timeout=read_timeout),
                lambda cmd: conn.send_command(cmd, read_timeout=read_timeout),
                results,
            )
    except Exception as e:  # netmiko surfaces many exception types; collapse here
        return BatchResult(
            device=device.name, mode=mode, ok=False, error=str(e), results=results
        )

    return BatchResult(device=device.name, mode=mode, ok=True, results=results)


def _run_fake_batch(
    device: Device, mode: Mode, commands: list[str], line_limit: int
) -> BatchResult:
    results: list[CommandResult] = []
    _run_commands(
        mode,
        commands,
        line_limit,
        lambda cmds: fake_device.apply_config(device.name, cmds),
        lambda cmd: fake_device.run_show(device.name, cmd),
        results,
    )
    return BatchResult(device=device.name, mode=mode, ok=True, results=results)


def _run_simulated_batch(
    topology: TopologyStore, device: Device, mode: Mode, commands: list[str], line_limit: int
) -> BatchResult:
    started = time.monotonic()
    world = sim.world_from_topology(topology.list(), topology.raw())
    out = sim.run_batch(world, device.name, mode, commands)
    if out.config is not None:
        topology.set_sim_config(device.name, out.config)
    each_ms = int((time.monotonic() - started) * 1000) // max(len(out.outputs), 1)
    results = []
    for command, raw in out.outputs:
        text, truncated = _truncate(raw, line_limit)
        results.append(CommandResult(command, text, truncated, each_ms))
    return BatchResult(
        device=device.name, mode=mode, ok=out.ok, error=out.error,
        results=results, sim_config=out.config,
    )


def _run_commands(
    mode: Mode,
    commands: list[str],
    line_limit: int,
    send_config: Callable[[list[str]], str],
    send_show: Callable[[str], str],
    results: list[CommandResult],
) -> None:
    """Run one batch, appending each result as it finishes so a failure part
    way through keeps what already ran. Config mode yields one combined
    transcript, reported under a synthetic command key."""
    if mode == "config":
        results.append(_timed("; ".join(commands), line_limit, send_config, commands))
    else:
        for cmd in commands:
            results.append(_timed(cmd, line_limit, send_show, cmd))


def _timed(command: str, line_limit: int, run: Callable[[Any], str], arg: Any) -> CommandResult:
    started = time.monotonic()
    raw = run(arg)
    duration = int((time.monotonic() - started) * 1000)
    output, truncated = _truncate(raw, line_limit)
    return CommandResult(
        command=command, output=output, truncated=truncated, duration_ms=duration
    )


class Executor:
    def __init__(
        self,
        topology: TopologyStore,
        creds: CredentialStore,
        max_parallel: int = DEFAULT_MAX_PARALLEL,
        line_limit: int = DEFAULT_OUTPUT_LINE_LIMIT,
        conn_timeout: float = DEFAULT_CONN_TIMEOUT,
        read_timeout: float = DEFAULT_READ_TIMEOUT,
    ) -> None:
        self._topology = topology
        self._creds = creds
        self._semaphore = asyncio.Semaphore(max_parallel)
        self._line_limit = line_limit
        self._conn_timeout = conn_timeout
        self._read_timeout = read_timeout
        # One lock per device so batches against the same device never open
        # overlapping SSH sessions (config interleaving hazard). Created on
        # first use; device counts are small, so no eviction.
        self._device_locks: dict[str, asyncio.Lock] = {}

    def set_creds(self, creds: CredentialStore) -> None:
        """Swap the credential store in place (unlock, edits), keeping the
        per-device locks and the parallelism bound of in-flight sessions."""
        self._creds = creds

    def _lock_for(self, device_name: str) -> asyncio.Lock:
        lock = self._device_locks.get(device_name)
        if lock is None:
            lock = asyncio.Lock()
            self._device_locks[device_name] = lock
        return lock

    async def run_exclusive(
        self, device_name: str, fn: Callable[[], T], timeout: float
    ) -> T:
        """Run `fn` in a worker thread holding the device's lock and a
        parallelism slot, and return its result.

        Raises asyncio.TimeoutError if it takes longer than `timeout`. The
        worker thread can't be killed (only netmiko's own conn/read timeouts
        free it), so on a timeout the lock and slot stay held until the thread
        actually finishes: a later session to the same device waits for the
        abandoned one instead of overlapping it on the same SSH/console line.
        That wait is bounded by `timeout` too (DeviceBusyError), so a hung
        session can't hang every later request to the device. Waiting for a
        parallelism slot is normal queueing and isn't counted.
        """
        lock = self._lock_for(device_name)
        try:
            await asyncio.wait_for(lock.acquire(), timeout)
        except asyncio.TimeoutError:
            raise DeviceBusyError(
                f"{device_name} is still busy with an earlier session that hasn't "
                "finished (it may have timed out); try again shortly"
            ) from None
        try:
            await self._semaphore.acquire()
        except BaseException:
            lock.release()
            raise

        def _release(fut: asyncio.Future[T]) -> None:
            self._semaphore.release()
            lock.release()
            # Nobody may be waiting for the result any more (timed out):
            # retrieve the exception so asyncio doesn't log it as unhandled.
            if not fut.cancelled():
                fut.exception()

        try:
            task = asyncio.ensure_future(asyncio.to_thread(fn))
        except BaseException:
            self._semaphore.release()
            lock.release()
            raise
        task.add_done_callback(_release)
        # Not wait_for: cancelling the waiter (timeout, or the client going
        # away) must not cancel the task, whose completion releases the lock.
        done, _ = await asyncio.wait({task}, timeout=timeout)
        if task not in done:
            raise asyncio.TimeoutError
        return task.result()

    async def execute(
        self, batches: list[dict]
    ) -> list[BatchResult]:
        """Run every batch concurrently. Per-batch failures are returned in
        the result list — they do not raise."""
        tasks = [self._run_one(b) for b in batches]
        return await asyncio.gather(*tasks)

    async def _run_one(self, batch: dict) -> BatchResult:
        device_name = batch["device"]
        mode: Mode = batch.get("mode", "show")
        commands = batch["commands"]
        line_limit = batch.get("max_lines") or self._line_limit

        try:
            device = self._topology.get(device_name)
        except KeyError as e:
            return BatchResult(device=device_name, mode=mode, ok=False, error=str(e))

        # Fake/simulated devices skip the netmiko + credential path entirely.
        # The Simulator runs inline, with no await, so Batches on simulated
        # devices never interleave.
        if device.simulated:
            return _run_simulated_batch(self._topology, device, mode, commands, line_limit)
        if device.vendor == "fake":
            return _run_fake_batch(device, mode, commands, line_limit)

        cred: Optional[Credential] = None
        login_error = console_login_error(device)
        if login_error:
            # Fail fast instead of connecting just to hit the login prompt.
            return BatchResult(device=device_name, mode=mode, ok=False, error=login_error)
        if device.credential_ref or device.transport != "console":
            try:
                cred = self._creds.get(device.credential_ref)
            except KeyError as e:
                return BatchResult(device=device_name, mode=mode, ok=False, error=str(e))

        # Overall backstop so a response always comes back even if netmiko
        # misbehaves; netmiko's conn/read timeouts are what actually free the
        # worker thread (see run_exclusive).
        timeout = (
            self._conn_timeout
            + (console_module.LOGIN_DEADLINE if device.transport == "console" else 0)
            + self._read_timeout * max(len(commands), 1)
            + BATCH_TIMEOUT_MARGIN
        )
        username = cred.username if cred else None
        password = cred.password if cred else None
        enable_password = cred.enable_password if cred else None
        try:
            return await self.run_exclusive(
                device.name,
                lambda: _run_batch_sync(
                    device,
                    mode,
                    commands,
                    username,
                    password,
                    enable_password,
                    line_limit,
                    self._conn_timeout,
                    self._read_timeout,
                ),
                timeout,
            )
        except DeviceBusyError as e:
            return BatchResult(device=device.name, mode=mode, ok=False, error=str(e))
        except asyncio.TimeoutError:
            return BatchResult(
                device=device.name,
                mode=mode,
                ok=False,
                error=f"timed out after {timeout:.0f}s",
            )
