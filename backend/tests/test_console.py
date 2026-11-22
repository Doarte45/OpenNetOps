"""Console login state machine, driven by a scripted fake serial line."""

from __future__ import annotations

import pytest

from opennetops_backend import console
from opennetops_backend.console import ConsoleLoginError, console_login


class ScriptedConsole:
    """Replies to each write with the next scripted chunk once the write
    matches the expected input (None = accept anything)."""

    def __init__(self, script: list[tuple[str | None, str]], banner: str = ""):
        self.script = list(script)
        self.pending = banner
        self.writes: list[str] = []

    def write_channel(self, data: str) -> None:
        self.writes.append(data)
        if not self.script:
            return
        expect, reply = self.script[0]
        if expect is None or expect == data:
            self.script.pop(0)
            self.pending += reply

    def read_channel(self) -> str:
        out, self.pending = self.pending, ""
        return out


@pytest.fixture(autouse=True)
def fast_reads(monkeypatch):
    # Collapse the quiet-period waits so tests run instantly.
    real = console._read_until_quiet
    monkeypatch.setattr(
        console, "_read_until_quiet", lambda conn, quiet=0.6, max_wait=4.0: real(conn, 0.01, 0.05)
    )


def test_login_with_username_and_password():
    conn = ScriptedConsole(
        [
            ("\r", "\nWelcome to VyOS\nvyos login: "),
            ("vyos\r", "vyos\nPassword: "),
            ("test\r", "\nLinux vyos 6.6\nvyos@vyos:~$ "),
        ]
    )
    console_login(conn, "vyos", "vyos", "test", deadline=5)
    assert conn.writes == ["\r", "vyos\r", "test\r"]


def test_already_logged_in():
    conn = ScriptedConsole([("\r", "\nPC1> ")])
    console_login(conn, "vpcs", None, None, deadline=5)
    assert conn.writes == ["\r"]


def test_mikrotik_login_suffix_license_and_ansi():
    conn = ScriptedConsole(
        [
            ("\r", "\x1b[1;1H\x1b[H\x1b[J\x1bcMikroTik 7.23.7\nCHR Login: "),
            ("admin+ct511w4098h\r", "admin+ct511w4098h\nPassword: "),
            ("test\r", "\n\nDo you want to see the software license? [Y/n]: "),
            ("n\r", "n\n\x1b[9999B\x1b7\x1b8[admin@CHR] > "),
        ]
    )
    console_login(conn, "mikrotik_routeros", "admin", "test", deadline=5)
    assert conn.writes[-1] == "n\r"


def test_rejected_password():
    conn = ScriptedConsole(
        [
            ("\r", "alpine login: "),
            ("root\r", "Password: "),
            ("bad\r", "\nLogin incorrect\nalpine login: "),
        ]
    )
    with pytest.raises(ConsoleLoginError, match="rejected"):
        console_login(conn, "linux", "root", "bad", deadline=5)


def test_login_needed_but_no_credential():
    conn = ScriptedConsole([("\r", "alpine login: ")])
    with pytest.raises(ConsoleLoginError, match="no credential"):
        console_login(conn, "linux", None, None, deadline=5)


def test_forced_password_change_is_reported():
    conn = ScriptedConsole(
        [
            ("\r", "CHR Login: "),
            (None, "Password: "),
            (None, "\nChange your password (Ctrl-C to skip)\nnew password> "),
        ]
    )
    with pytest.raises(ConsoleLoginError, match="new password"):
        console_login(conn, "mikrotik_routeros", "admin", "", deadline=5)


def test_cisco_setup_dialog_is_declined():
    conn = ScriptedConsole(
        [
            ("\r", "Would you like to enter the initial configuration dialog? [yes/no]: "),
            ("no\r", "\nPress RETURN to get started!\n"),
            ("\r", "\nRouter>"),
        ]
    )
    console_login(conn, "cisco_ios", None, None, deadline=5)
    assert conn.writes == ["\r", "no\r", "\r"]


def test_silent_console_times_out():
    conn = ScriptedConsole([])
    with pytest.raises(ConsoleLoginError, match="no CLI prompt"):
        console_login(conn, "vyos", "vyos", "test", deadline=0.3)


@pytest.mark.parametrize(
    "line",
    [
        "R1#",
        "R1>",
        "R1(config)# ",
        "vyos@vyos:~$ ",
        "root@alpine:~# ",
        "[admin@MikroTik] > ",
        "user@junos> ",
        "router1%",
        "user@host% ",
        "PC1> ",
        "localhost>",
        "<Huawei>",
        "<R1> ",
    ],
)
def test_prompt_detection_accepts_real_prompts(line):
    assert console._is_prompt(line)


@pytest.mark.parametrize(
    "line",
    [
        "Loading 100%",
        "Booting kernel... 50%",
        "Booting kernel...50%",
        "Decompressing 12.5%",
        "[ 42%]",
        "Press <Enter>",
        "Press <RETURN> to get started>",
        "Starting services...",
        "",
    ],
)
def test_prompt_detection_rejects_boot_output(line):
    assert not console._is_prompt(line)


def test_progress_line_is_not_taken_for_a_prompt():
    # A progress line before the real login prompt must not end the login.
    conn = ScriptedConsole(
        [
            ("\r", "\nLoading 100%"),
            ("\r", "\nvyos login: "),
            ("vyos\r", "vyos\nPassword: "),
            ("test\r", "\nvyos@vyos:~$ "),
        ]
    )
    console_login(conn, "vyos", "vyos", "test", deadline=5)
    assert conn.writes == ["\r", "\r", "vyos\r", "test\r"]
