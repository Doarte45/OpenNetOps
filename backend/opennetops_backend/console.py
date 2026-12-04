"""Console (telnet) transport — used for GNS3 nodes.

A GNS3 node's console is a raw telnet stream to the VM's serial port, so the
device may be sitting at a login prompt, at a shell, half-way through boot, or
in a setup wizard. We connect with netmiko's terminal-server driver (which
does no login of its own), walk the device to a CLI prompt here, then
`redispatch` to the vendor's normal driver so the rest of the executor works
exactly as it does over SSH.
"""

from __future__ import annotations

import re
import time
from typing import Any, Optional

from .vendors import device_type_for

# Ordered by how specific they are; checked against the tail of the output.
_LOGIN_RE = re.compile(r"(?:login|username|user name|user)\s*:\s*$", re.I)
_PASSWORD_RE = re.compile(r"password\s*:\s*$", re.I)
_NEW_PASSWORD_RE = re.compile(r"new password\s*>?\s*:?\s*$|must change your password", re.I)
_LICENSE_RE = re.compile(r"see the software license\?.*$", re.I)
_SETUP_DIALOG_RE = re.compile(r"initial configuration dialog\?.*$|\[yes/no\]:?\s*$", re.I)
_PRESS_RETURN_RE = re.compile(r"press return to get started|press enter to", re.I)
_LOGIN_FAILED_RE = re.compile(
    r"login incorrect|authentication failed|% (?:bad|login invalid)|login failed|access denied",
    re.I,
)
# A CLI prompt: the whole (last) line is word-ish characters then one of the
# usual terminators. Anchored at the start so "Press <Enter>" (the "<" isn't
# prompt material) can't match on its "Enter>" suffix.
# Huawei VRP's user view wraps the whole prompt in angle brackets: <R1>.
_PROMPT_RE = re.compile(
    r"^\s*(?:[\w.\-@:~/\[\]() ]{1,80}[>#$%]|<[\w.\-@:~/() ]{1,80}>)\s*$"
)
# Boot/progress output that otherwise looks like a "%" prompt: "Loading 100%",
# "Booting kernel... 50%", "[ 42.5%]". A hostname ending in a digit
# ("router1%") is still a prompt.
_PROGRESS_RE = re.compile(r"(?:^|[\s.\[(])\d{1,3}(?:\.\d+)?\s*%\s*\]?\s*$")


def _is_prompt(line: str) -> bool:
    return bool(_PROMPT_RE.search(line)) and not _PROGRESS_RE.search(line)
# CSI / OSC escape sequences plus stray "ESC c" (terminal reset).
_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[78c=>]")

LOGIN_DEADLINE = 45.0  # seconds; a node that is still booting may need a while

# MikroTik login options: no colours, no terminal auto-detection, wide/tall
# terminal — the same suffix netmiko's SSH driver appends.
_MIKROTIK_LOGIN_SUFFIX = "+ct511w4098h"


class ConsoleLoginError(Exception):
    pass


def _strip(text: str) -> str:
    return _ANSI_RE.sub("", text).replace("\r", "")


def _tail(text: str) -> str:
    lines = [ln for ln in _strip(text).split("\n") if ln.strip()]
    return lines[-1] if lines else ""


def _looks_cred_prompt(text: str) -> bool:
    """True when the tail is unambiguously a login/password prompt.

    Only credential prompts use the fast quiet cutoff; generic CLI prompts
    (`>` / `#`) wait for the full quiet window so banners or slow boot lines
    ending in `>` / `#` are never mistaken for a settled CLI prompt.
    """
    tail = _tail(text)
    return bool(tail and (_PASSWORD_RE.search(tail) or _LOGIN_RE.search(tail)))


def _read_until_quiet(conn: Any, quiet: float = 0.6, max_wait: float = 4.0) -> str:
    """Read until the device stops sending for `quiet` seconds."""
    out = ""
    started = time.monotonic()
    last_data = started
    poll = min(0.02, quiet / 2) if quiet > 0 else 0.0
    # Login reads use the default quiet>=0.6 and can exit early on unambiguous
    # credential prompts; post-login drains pass quiet<0.6 and always drain fully.
    fast_quiet = min(0.08, quiet) if quiet >= 0.6 else quiet
    while True:
        chunk = conn.read_channel()
        now = time.monotonic()
        if chunk:
            out += chunk
            last_data = now
        else:
            idle = now - last_data
            if idle >= quiet or (fast_quiet < quiet and out and idle >= fast_quiet and _looks_cred_prompt(out)):
                break
        if now - started >= max_wait:
            break
        if poll > 0:
            time.sleep(poll)
    return out


def console_login(
    conn: Any,
    vendor: str,
    username: Optional[str],
    password: Optional[str],
    deadline: float = LOGIN_DEADLINE,
) -> str:
    """Drive a freshly opened console to a CLI prompt. Returns the transcript."""
    transcript = ""
    end = time.monotonic() + deadline
    sent_username = False
    sent_password = False
    # Everything after `mark` arrived since our last write; we only react to
    # that, so a prompt we already answered isn't mistaken for a new one while
    # the device is still thinking (e.g. checking a password).
    mark = 0
    idle_rounds = 0

    def send(data: str) -> None:
        nonlocal mark, idle_rounds
        mark = len(transcript)
        idle_rounds = 0
        conn.write_channel(data)

    send("\r")
    while time.monotonic() < end:
        out = _read_until_quiet(conn)
        transcript += out
        recent = _strip(transcript[mark:])
        if not recent.strip():
            idle_rounds += 1
            if idle_rounds >= 3:
                send("\r")
            continue
        tail = _tail(recent)

        if sent_password and _LOGIN_FAILED_RE.search(recent):
            raise ConsoleLoginError(
                "console login was rejected — check the credential assigned to this device"
            )
        if _NEW_PASSWORD_RE.search(tail):
            raise ConsoleLoginError(
                "the device wants a new password set on first login — log in once from "
                "the GNS3 console, set the password, and store it as this device's credential"
            )
        if _LICENSE_RE.search(tail):
            send("n\r")
            continue
        if _SETUP_DIALOG_RE.search(tail):
            send("no\r")
            continue
        if _PASSWORD_RE.search(tail):
            if password is None:
                raise ConsoleLoginError(
                    "the console asked for a password but no credential is assigned to this device — "
                    "pick one in the inspector"
                )
            if sent_password and not sent_username:
                raise ConsoleLoginError("console login was rejected (password prompt repeated)")
            send(password + "\r")
            sent_password = True
            sent_username = False
            continue
        if _LOGIN_RE.search(tail):
            if not username:
                raise ConsoleLoginError(
                    "the console asked for a username but no credential is assigned to this device — "
                    "pick one in the inspector"
                )
            if sent_password:
                # Back at the login prompt right after sending a password.
                raise ConsoleLoginError(
                    "console login was rejected — check the credential assigned to this device"
                )
            user = username
            if vendor == "mikrotik_routeros" and "+" not in user:
                user += _MIKROTIK_LOGIN_SUFFIX
            send(user + "\r")
            sent_username = True
            continue
        if _PRESS_RETURN_RE.search(recent):
            send("\r")
            continue
        if _is_prompt(tail):
            return transcript
        # Nothing recognisable yet (booting, or the line was idle) — nudge it.
        send("\r")
    raise ConsoleLoginError(
        f"no CLI prompt on the console after {deadline:.0f}s "
        f"(is the node started and finished booting?) last output: {_tail(transcript)!r}"
    )


# ---- VPCS --------------------------------------------------------------


_VPCS_CLASS: Optional[type] = None


def _vpcs_class() -> type:
    """netmiko has no VPCS driver; this minimal one treats config batches as
    plain command sequences (VPCS has no config mode)."""
    global _VPCS_CLASS
    if _VPCS_CLASS is not None:
        return _VPCS_CLASS
    from netmiko.base_connection import BaseConnection

    class VpcsConnection(BaseConnection):
        def session_preparation(self) -> None:
            self._test_channel_read(pattern=r">")
            self.set_base_prompt(alt_prompt_terminator=">", pri_prompt_terminator=">")

        def check_config_mode(self, check_string: str = "", pattern: str = "", force_regex: bool = False) -> bool:
            return True

        def config_mode(self, config_command: str = "", pattern: str = "", re_flags: int = 0) -> str:
            return ""

        def exit_config_mode(self, exit_config: str = "", pattern: str = "") -> str:
            return ""

        def check_enable_mode(self, check_string: str = "") -> bool:
            return True

        def enable(self, *args: Any, **kwargs: Any) -> str:
            return ""

        def save_config(self, *args: Any, **kwargs: Any) -> str:
            self.send_command("save")
            return ""

    _VPCS_CLASS = VpcsConnection
    return VpcsConnection


def open_console(
    host: str,
    port: int,
    vendor: str,
    username: Optional[str],
    password: Optional[str],
    secret: Optional[str],
    conn_timeout: float,
    connect_handler: Any,
) -> Any:
    """Open a console session and return a vendor-specific netmiko connection."""
    from netmiko.ssh_dispatcher import redispatch

    conn = connect_handler(
        device_type="generic_termserver_telnet",
        host=host,
        port=port,
        username=username or "",
        password=password or "",
        secret=secret or "",
        conn_timeout=conn_timeout,
        # Consoles are slower and noisier than SSH; be patient with prompts.
        global_delay_factor=1,
        fast_cli=False,
    )
    try:
        console_login(conn, vendor, username, password)
        # netmiko's telnet RETURN is "\r\n", which a serial console reads as
        # two Enter presses — every command would leave an extra prompt in
        # its output. A bare CR is what a terminal sends.
        conn.RETURN = "\r"
        if vendor == "vpcs":
            conn.device_type = "vpcs"
            conn.__class__ = _vpcs_class()
            conn._try_session_preparation()
        else:
            redispatch(conn, device_type=device_type_for(vendor))
        # Session preparation (paging off, prompt discovery) echoes prompts of
        # its own; drain those too or the first command reads a stale one.
        _read_until_quiet(conn, quiet=0.5, max_wait=2.0)
    except Exception:
        try:
            conn.remote_conn.close()
        except Exception:
            pass
        raise
    return conn
