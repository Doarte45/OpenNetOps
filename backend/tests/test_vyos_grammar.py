"""VyOS's grammar in the Simulator: the generated tree, the validators
against real VyOS's verdicts and messages, and path errors."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from opennetops_backend.sim import vyos_grammar
from opennetops_backend.sim.vyos_grammar import validators
from opennetops_backend.sim.vyos_grammar.walk import PathError, resolve

REAL = json.loads((Path(__file__).parent / "fixtures/vyos-validators-real.json").read_text())

# A real message that is a program's usage text or a traceback (an argument
# the validator took for an option): only the verdict is compared.
_NOISE = ("usage:", "Usage:", "Traceback", "/usr/libexec/vyos/validators/", "grep:",
          "Error: wrong number of arguments")


def _cases():
    for key, values in sorted(REAL.items()):
        name, _, arg = key.partition(" ")
        if name not in validators.UNPORTED:
            yield pytest.param(name, arg, values, id=key)


@pytest.mark.parametrize("name,arg,values", list(_cases()))
def test_validator_matches_real_vyos(name: str, arg: str, values: dict) -> None:
    wrong = []
    for value, (rc, out) in values.items():
        ok, msg = validators.run(name, arg, value)
        if ok != (rc == 0):
            wrong.append(f"{value!r}: VyOS {'accepts' if rc == 0 else 'refuses'} it ({out.strip()!r})")
        elif not ok and not out.lstrip().startswith(_NOISE) and msg.strip() != out.strip():
            wrong.append(f"{value!r}: VyOS says {out.strip()!r}, we say {msg.strip()!r}")
    assert not wrong, "\n".join(wrong)


def test_every_validator_the_grammar_uses_is_ported_or_known_unported() -> None:
    names = {name for name, _ in vyos_grammar.validators_in_use()}
    assert names - set(validators.CHECKS) - validators.UNPORTED == set()


def test_grammar_is_pinned_and_complete() -> None:
    meta = vyos_grammar.meta()
    assert meta["vyos_1x_commit"].startswith("d6fdf9db8")
    assert {"interfaces", "protocols", "firewall", "nat", "service", "system"} <= set(meta["top"])


@pytest.mark.parametrize(
    "path,error",
    [
        (("interfaces", "bogus"), "Configuration path: interfaces [bogus] is not valid"),
        (("system", "host-name"), "Configuration path: [system host-name] requires a value"),
        (("system", "host-name", "a", "b"), "Configuration path: system host-name a [b] is not valid"),
        (("interfaces", "ethernet"), "Configuration path: [interfaces ethernet] requires a value"),
        ((), "Need to specify the config node to set"),
    ],
)
def test_path_errors_name_the_word_vyos_refuses(path, error) -> None:
    with pytest.raises(PathError) as e:
        resolve(path)
    assert e.value.summary == error


def test_a_path_may_stop_at_a_node_or_tag() -> None:
    roles = [s.role for s in resolve(("protocols", "ospf", "area", "0"))]
    assert roles == ["name", "name", "name", "tag"]


def test_vyos_attribution_ships_with_the_grammar():
    here = Path(vyos_grammar.__file__).parent
    assert "GNU GENERAL PUBLIC LICENSE" in (here / "COPYING").read_text()
    assert vyos_grammar.meta()["vyos_1x_commit"] in (here / "NOTICE.md").read_text()


def test_show_version_says_the_device_is_simulated():
    from opennetops_backend.sim.vyos_show import show_version

    out = show_version("r1")
    assert "it is not VyOS" in out
    assert "registered trademark of VyOS Networks" in out


# Leaf names that look secret but hold settings or references, not secrets.
NOT_SECRETS = {
    "disable-password-authentication", "disable-rekey", "hostkey-algorithm", "key-exchange", "key-name",
    "keyboard-layout", "local-block-keyword", "local-key", "password-protected",
    "pubkey-accepted-algorithm", "public-key", "remote-key", "rsa-key-size",
    "secret-length", "secret-type",
}


def test_every_secret_looking_leaf_is_masked_or_known_safe():
    import re

    from opennetops_backend.sim.vyos_config import SECRET_LEAVES

    found: set[str] = set()

    def walk(node, name):
        if node.get("k") == "l" and re.search(r"secret|passw|key", name):
            found.add(name)
        for k, c in node.get("c", {}).items():
            walk(c, k)

    for top in vyos_grammar.top_names():
        walk(vyos_grammar._top(top), top)
    assert found - SECRET_LEAVES - NOT_SECRETS == set()
