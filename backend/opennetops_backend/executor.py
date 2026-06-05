"""Netmiko execution layer.

The agent emits batches of `{device, mode, commands[]}`. We run all batches
concurrently using asyncio with a bounded thread pool — netmiko is synchronous,
so each batch occupies one worker thread for the duration of its SSH session.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Literal, Optional

from .creds import CredentialStore
from . import fake_device
from .topology import Device, TopologyStore
from .vendors import device_type_for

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

DEFAULT_MAX_PARALLEL = 10
DEFAULT_OUTPUT_LINE_LIMIT = 500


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


def _truncate(text: str, line_limit: int) -> tuple[str, bool]:
    lines = text.splitlines()
    if len(lines) <= line_limit:
        return text, False
    head = "\n".join(lines[:line_limit])
    return f"{head}\n... [truncated {len(lines) - line_limit} lines]", True


def _run_batch_sync(
    device: Device,
    mode: Mode,
    commands: list[str],
    username: str,
    password: str,
    enable_password: Optional[str],
    line_limit: int,
) -> BatchResult:
    conn_params = {
        "device_type": device_type_for(device.vendor),
        "host": device.mgmt_ip,
        "port": device.mgmt_port,
        "username": username,
        "password": password,
    }
    if enable_password:
        conn_params["secret"] = enable_password

    results: list[CommandResult] = []
    try:
        with _connect_handler()(**conn_params) as conn:
            if enable_password:
                conn.enable()
            if mode == "config":
                started = time.monotonic()
                raw = conn.send_config_set(commands)
                duration = int((time.monotonic() - started) * 1000)
                output, truncated = _truncate(raw, line_limit)
                # In config mode netmiko returns one combined transcript; we
                # surface it under a synthetic command key for clarity.
                results.append(
                    CommandResult(
                        command="; ".join(commands),
                        output=output,
                        truncated=truncated,
                        duration_ms=duration,
                    )
                )
            else:
                for cmd in commands:
                    started = time.monotonic()
                    raw = conn.send_command(cmd)
                    duration = int((time.monotonic() - started) * 1000)
                    output, truncated = _truncate(raw, line_limit)
                    results.append(
                        CommandResult(
                            command=cmd,
                            output=output,
                            truncated=truncated,
                            duration_ms=duration,
                        )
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
    if mode == "config":
        started = time.monotonic()
        raw = fake_device.apply_config(device.name, commands)
        duration = int((time.monotonic() - started) * 1000)
        output, truncated = _truncate(raw, line_limit)
        results.append(
            CommandResult(
                command="; ".join(commands),
                output=output,
                truncated=truncated,
                duration_ms=duration,
            )
        )
    else:
        for cmd in commands:
            started = time.monotonic()
            raw = fake_device.run_show(device.name, cmd)
            duration = int((time.monotonic() - started) * 1000)
            output, truncated = _truncate(raw, line_limit)
            results.append(
                CommandResult(
                    command=cmd,
                    output=output,
                    truncated=truncated,
                    duration_ms=duration,
                )
            )
    return BatchResult(device=device.name, mode=mode, ok=True, results=results)


class Executor:
    def __init__(
        self,
        topology: TopologyStore,
        creds: CredentialStore,
        max_parallel: int = DEFAULT_MAX_PARALLEL,
        line_limit: int = DEFAULT_OUTPUT_LINE_LIMIT,
    ) -> None:
        self._topology = topology
        self._creds = creds
        self._semaphore = asyncio.Semaphore(max_parallel)
        self._line_limit = line_limit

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

        try:
            device = self._topology.get(device_name)
        except KeyError as e:
            return BatchResult(device=device_name, mode=mode, ok=False, error=str(e))

        # Fake/simulated devices skip the netmiko + credential path entirely.
        if device.vendor == "fake":
            return _run_fake_batch(device, mode, commands, self._line_limit)

        try:
            cred = self._creds.get(device.credential_ref)
        except KeyError as e:
            return BatchResult(device=device_name, mode=mode, ok=False, error=str(e))

        async with self._semaphore:
            return await asyncio.to_thread(
                _run_batch_sync,
                device,
                mode,
                commands,
                cred.username,
                cred.password,
                cred.enable_password,
                self._line_limit,
            )
