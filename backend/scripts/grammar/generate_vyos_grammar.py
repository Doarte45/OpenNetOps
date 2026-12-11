"""Generate the Simulator's VyOS configuration grammar from vyos-1x's XML
interface definitions, pinned to the commit the lab's VyOS image runs.

    python backend/scripts/grammar/generate_vyos_grammar.py [--source DIR]

Without --source it downloads the pinned vyos-1x tarball into a temporary
directory. It writes one JSON file per top-level node into
backend/opennetops_backend/sim/vyos_grammar/config/, plus meta.json.

Node encoding (keys omitted when empty or false):
    k   kind: "n" node, "t" tagNode, "l" leafNode
    c   children, by name
    h   help text
    vh  value help: [[format, description], ...]
    r   constraint regexes (a value passes if any regex or validator does)
    x   constraint validators: [[name, argument], ...]
    g   constraint groups: [{"r": [...], "x": [...]}, ...] (each must pass)
    e   constraintErrorMessage
    cl  completion values; cp completion config paths; cs completion scripts
    m   multi; v valueless; s secret; hid hidden; o keepChildOrder
    d   default value
"""

from __future__ import annotations

import argparse
import glob
import io
import json
import os
import re
import tarfile
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

# `dpkg -l vyos-1x` on the lab image (VyOS 2026.02.12-0026-rolling) reports
# 999.0-13682-gd6fdf9db8: vyos-1x commit d6fdf9db8.
VYOS_1X_COMMIT = "d6fdf9db8497164921afb28abc22f1c7bcd18f52"
VYOS_IMAGE = "2026.02.12-0026-rolling"
TARBALL = "https://codeload.github.com/vyos/vyos-1x/tar.gz/{commit}"

OUT = Path(__file__).resolve().parents[2] / "opennetops_backend/sim/vyos_grammar"
_INCLUDE = re.compile(r"^ *#include <(.+)>$")


def transclude(path: str, directory: str) -> str:
    """vyos-1x's scripts/transclude-template: expand `#include <...>` lines."""
    out = []
    with open(path) as f:
        for line in f:
            m = _INCLUDE.match(line.rstrip("\n"))
            if m:
                for g in sorted(glob.glob(os.path.join(directory, m.group(1)))):
                    out.append(transclude(g, directory))
            else:
                out.append(line)
    return "".join(out)


def _text(el: ET.Element | None) -> str:
    return " ".join((el.text or "").split()) if el is not None else ""


def _constraint(el: ET.Element) -> dict[str, Any]:
    out: dict[str, Any] = {}
    regexes = [(r.text or "").strip() for r in el.findall("regex")]
    validators = []
    for v in el.findall("validator"):
        # A few definitions put arguments inside the name attribute.
        name, _, inline = v.get("name", "").partition(" ")
        arg = " ".join(x for x in (inline, v.get("argument", "")) if x)
        validators.append([name, arg])
    if regexes:
        out["r"] = regexes
    if validators:
        out["x"] = validators
    return out


def _properties(props: ET.Element | None, node: dict[str, Any]) -> None:
    if props is None:
        return
    if (h := _text(props.find("help"))):
        node["h"] = h
    vh = [[_text(v.find("format")), _text(v.find("description"))] for v in props.findall("valueHelp")]
    if vh:
        node["vh"] = vh
    c = props.find("constraint")
    if c is not None:
        node.update(_constraint(c))
    groups = [_constraint(g) for g in props.findall("constraintGroup")]
    if groups:
        node["g"] = groups
    if (e := _text(props.find("constraintErrorMessage"))):
        node["e"] = e
    for ch in props.findall("completionHelp"):
        for tag, key in (("list", "cl"), ("path", "cp"), ("script", "cs")):
            for item in ch.findall(tag):
                words = _text(item).split() if tag == "list" else [_text(item)]
                node.setdefault(key, []).extend(w for w in words if w not in node.get(key, []))
    for tag, key in (("multi", "m"), ("valueless", "v"), ("secret", "s"), ("hidden", "hid"), ("keepChildOrder", "o")):
        if props.find(tag) is not None:
            node[key] = 1


KINDS = {"node": "n", "tagNode": "t", "leafNode": "l"}


def _node(el: ET.Element) -> dict[str, Any]:
    node: dict[str, Any] = {"k": KINDS[el.tag]}
    _properties(el.find("properties"), node)
    d = el.find("defaultValue")
    if d is not None:
        node["d"] = (d.text or "").strip()
    kids = el.find("children")
    if kids is not None:
        node["c"] = {}
        for child in kids:
            if child.tag in KINDS:
                _merge(node["c"], child.get("name", ""), _node(child))
    return node


def _merge(siblings: dict[str, Any], name: str, node: dict[str, Any]) -> None:
    """Nodes with the same name in several files are one node."""
    old = siblings.get(name)
    if old is None:
        siblings[name] = node
        return
    for key, value in node.items():
        if key == "c":
            for n, child in value.items():
                _merge(old.setdefault("c", {}), n, child)
        elif key not in old:
            old[key] = value


def build(source: Path) -> dict[str, Any]:
    root: dict[str, Any] = {}
    defs = source / "interface-definitions"
    for path in sorted(defs.glob("*.xml.in")):
        xml = transclude(str(path), str(defs))
        doc = ET.fromstring(xml)
        for el in doc:
            if el.tag in KINDS:
                _merge(root, el.get("name", ""), _node(el))
    return root


def _fetch(commit: str, into: Path) -> Path:
    with urllib.request.urlopen(TARBALL.format(commit=commit)) as r:
        data = r.read()
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        members = [m for m in tar.getmembers() if "/interface-definitions/" in m.name and m.isfile()]
        tar.extractall(into, members=members, filter="data")
    return next(into.iterdir())


def write(root: dict[str, Any], out: Path) -> None:
    cfg = out / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    for old in cfg.glob("*.json"):
        old.unlink()
    for name, node in sorted(root.items()):
        text = json.dumps(node, separators=(",", ":"), sort_keys=True)
        (cfg / f"{name}.json").write_text(text + "\n")
    meta = {"vyos_1x_commit": VYOS_1X_COMMIT, "vyos_image": VYOS_IMAGE, "top": sorted(root)}
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--source", type=Path, help="a vyos-1x checkout at the pinned commit")
    ap.add_argument("--out", type=Path, default=OUT)
    args = ap.parse_args()
    if args.source:
        write(build(args.source), args.out)
        return
    with tempfile.TemporaryDirectory() as tmp:
        write(build(_fetch(VYOS_1X_COMMIT, Path(tmp))), args.out)


if __name__ == "__main__":
    main()
