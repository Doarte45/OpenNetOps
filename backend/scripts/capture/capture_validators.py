"""Capture what every VyOS value validator the grammar uses says about a bank
of sample values, on a real VyOS in GNS3, into
backend/tests/fixtures/vyos-validators-real.json.

    backend/.venv/bin/python backend/scripts/capture/capture_validators.py
    backend/.venv/bin/python backend/scripts/capture/capture_validators.py --lists

--lists instead captures the lists some validators look values up in into
opennetops_backend/sim/vyos_grammar/system.json.

test_vyos_grammar.py checks the Simulator's validators against it: same
verdict, same message.
"""

from __future__ import annotations

import json
import re
import shlex
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[1])]

from gns3lab import lab, load_env, mgmt_address, open_vyos, vyos_login  # noqa: E402

from opennetops_backend.sim.vyos_grammar import validators_in_use  # noqa: E402

OUT = HERE.parents[1] / "tests/fixtures/vyos-validators-real.json"
VALIDATORS = "/usr/libexec/vyos/validators"

# Values chosen to hit each validator's edges.
SAMPLES = [
    "", "abc", "0", "1", "-1", "5", "65535", "65536", "70000", "4294967295", "4294967296", "1.5", "+3",
    "1-10", "10-1", "5-5", "1-70000", "1,2", "10.0.0.1", "10.0.0.300", "0.0.0.0", "255.255.255.255",
    "10.0.0.0/24", "10.0.0.1/24", "10.0.0.1/32", "10.0.0.1/33", "0.0.0.0/0", "224.0.0.5", "239.1.1.1",
    "10.0.0.1-10.0.0.5", "10.0.0.5-10.0.0.1", "!10.0.0.1", "!10.0.0.0/24", "2001:db8::1", "2001:db8::/64",
    "2001:db8::1/64", "2001:db8::1/129", "fe80::1", "ff02::5", "::", "2001:db8::1-2001:db8::5",
    "00:11:22:33:44:55", "01:00:5e:00:00:01", "00:11:22:33:44", "!00:11:22:33:44:55", "eth0", "eth1.10",
    "example.com", "a..b", "-bad.com", "host", "65000:100", "65000:100:200", "1.2.3.4:5", "rt:65000:1",
    "tcp", "udp", "6", "256", "!tcp", "all", "http", "80", "80,443", "1024-65535", "http://x.com",
    "https://x.com/a", "ftp://x.com", "/config/x", "/nonexistent", "dGVzdA==", "not base64!", "UTC",
    "Europe/Berlin", "Mars/Olympus", "0x8100", "802.1Q", "default", "mgmt", "a" * 70, "aaaa", "24",
]


def sample_pairs(pairs: set[tuple[str, str]], per_shape: int = 2) -> list[tuple[str, str]]:
    """Every validator with each shape of argument it takes, up to
    `per_shape` of each (the many `numeric --range A-B` variants differ only
    in their numbers)."""
    picked: dict[tuple[str, str], list[str]] = {}
    for name, arg in sorted(pairs):
        args = picked.setdefault((name, re.sub(r"\d+", "N", arg)), [])
        if len(args) < per_shape:
            args.append(arg)
    return [(name, a) for (name, _), args in picked.items() for a in args]


def script(pairs: list[tuple[str, str]]) -> str:
    """A shell script printing one JSON object per validator run."""
    lines = []
    for name, arg in pairs:
        for value in SAMPLES:
            # As the node.def templates call it (validate-value runs the
            # validator with the value appended).
            exe = shlex.quote(f"{VALIDATORS}/{name} {arg}".strip())
            cmd = f"/usr/libexec/vyos/validate-value --exec {exe} --value {shlex.quote(value)}"
            key = json.dumps([name, arg, value])
            lines.append(
                f"out=$({cmd} 2>&1); rc=$?; "
                f"python3 -c 'import json,sys; print(json.dumps([{key}, int(sys.argv[1]), sys.argv[2]]))'"
                f' "$rc" "$out"'
            )
    env = "export vyos_libexec_dir=/usr/libexec/vyos vyos_validators_dir=/usr/libexec/vyos/validators\n"
    return env + "\n".join(lines) + "\n"


LISTS_OUT = HERE.parents[1] / "opennetops_backend/sim/vyos_grammar/system.json"
LISTS_SCRIPT = r"""
python3 - <<'PY'
import json, subprocess
services = []
for line in open('/etc/services'):
    if not line.strip() or line[0] == '#':
        continue
    # As vyos-1x's port validators read it: whole lines, comments included.
    parts = line.split()
    services.append(parts[:1] + parts[2:])
zones = subprocess.run(['timedatectl', 'list-timezones'], capture_output=True, text=True).stdout.split()
ddns = subprocess.run('ddclient -list-protocols', shell=True, capture_output=True, text=True).stdout.split()
print(json.dumps({'services': services, 'timezones': zones, 'ddclient_protocols': ddns}))
PY
"""


def _ssh(L) -> "object":
    import paramiko

    L.add("R1", "VyOS")
    L.add_cloud()
    L.link("R1", 3, "MGMT", 0)
    L.start_all()
    address = mgmt_address(open_vyos(L, "R1"))
    user, password = vyos_login(load_env())
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(address, username=user, password=password, look_for_keys=False, allow_agent=False)
    return client


def capture_lists() -> None:
    """The lists some validators look values up in (/etc/services, time
    zones, ddclient protocols), for the Simulator's validators at runtime."""
    with lab("onops-capture-lists") as L:
        client = _ssh(L)
        _, stdout, _ = client.exec_command(LISTS_SCRIPT, timeout=600)
        data = json.loads(stdout.read())
        client.close()
    LISTS_OUT.write_text(json.dumps(data, separators=(",", ":"), sort_keys=True) + "\n")
    print(f"{len(data['services'])} services, {len(data['timezones'])} time zones -> {LISTS_OUT}")


def main() -> None:
    if "--lists" in sys.argv:
        capture_lists()
        return
    pairs = sample_pairs(validators_in_use())
    with lab("onops-capture-validators") as L:
        client = _ssh(L)
        stdin, stdout, _ = client.exec_command("bash -s", timeout=3600)
        stdin.write(script(pairs))
        stdin.channel.shutdown_write()
        results: dict[str, dict[str, list]] = {}
        for line in stdout:
            (name, arg, value), rc, out = json.loads(line)
            results.setdefault(f"{name} {arg}".strip(), {})[value] = [rc, out]
        client.close()
    OUT.write_text(json.dumps(results, indent=1, sort_keys=True) + "\n")
    print(f"{sum(map(len, results.values()))} runs of {len(results)} validators -> {OUT}")


if __name__ == "__main__":
    main()
