"""IOS's command line: each mode's commands as a tree of words, matched the
way IOS matches them (any unambiguous abbreviation of a keyword), with its
errors and its `?` help.

Real IOS has far more keywords than the Simulator models. A node can list
the ones it doesn't model (`others`, from ios_words.py); a word that only
matches one of those is a command the Simulator doesn't support, not a
typo, and the `^` of a typo lands where real IOS puts it: at the first
character that matches no keyword at all.
"""

from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field
from typing import Optional

from .help import Cmd

# Interface types the Simulator models, as IOS spells them, and its help.
IFACE_TYPES = {
    "FastEthernet": "Fast Ethernet interface",
    "GigabitEthernet": "Gigabit Ethernet interface",
    "Loopback": "Software-only interface",
    "Null": "Interface that drops all traffic",
}
LOOPBACK_MAX = 2147483647


@dataclass(frozen=True)
class Node(Cmd):
    """A word of an IOS command. A value has a `kind`: "ip", "mask",
    "int:A-B", "word", "line" (the rest of the line), "host" (an address or
    name), "iface" (one of the Device's interfaces), "iface+" (also a new
    Loopback), "iface0" (also Null0), "ifacep" (a port, no loopback)."""

    kind: str = ""
    # Real IOS keywords here the Simulator doesn't model.
    others: frozenset[str] = frozenset()
    # `children` and `others` are every keyword real IOS takes here, so a
    # word matching none of them is a typo, not a gap in the Simulator.
    closed: bool = False
    # Output modifiers (`| include ...`) may follow.
    pipe: bool = False
    # Options that may follow in any order, each once (ping's `repeat 3`).
    opts: tuple["Node", ...] = ()
    # Works, but `?` doesn't list it (as on real IOS).
    hidden: bool = False

    @property
    def placeholder(self) -> bool:
        return bool(self.kind)


def kw(word: str, help: str = "", *children: Node, **kwargs) -> Node:
    return Node(word, help, tuple(children), **kwargs)


def val(kind: str, label: str, help: str = "", *children: Node, example: str = "", **kwargs) -> Node:
    return Node(label, help, tuple(children), kind=kind, example=example, **kwargs)


@dataclass(frozen=True)
class Ctx:
    """What a Device's command line knows while matching: its interfaces."""

    ifaces: tuple[str, ...] = ()


@dataclass(frozen=True)
class Pipe:
    kind: str  # "include", "exclude", "begin", "section", "count"
    pattern: str


@dataclass
class Match:
    # Every word matched: the node, and its value (canonical for keywords
    # and interfaces).
    path: list[tuple[Node, str]] = field(default_factory=list)
    pipe: Optional[Pipe] = None

    @property
    def key(self) -> str:
        """The command's shape, keywords and value labels: "ip route A.B.C.D"."""
        return " ".join(n.word for n, _ in self.path)

    def values(self) -> list[str]:
        return [v for n, v in self.path if n.kind]

    def value(self, label: str, default: Optional[str] = None) -> Optional[str]:
        """The value of the first word with this label (or option keyword:
        the value that follows it)."""
        for i, (n, v) in enumerate(self.path):
            if n.word == label:
                if n.kind:
                    return v
                if i + 1 < len(self.path) and self.path[i + 1][0].kind:
                    return self.path[i + 1][1]
        return default

    def has(self, word: str) -> bool:
        return any(n.word == word and not n.kind for n, _ in self.path)


@dataclass
class Error:
    kind: str  # "invalid", "incomplete", "ambiguous", "unsupported"
    pos: int = 0


_TOKEN = re.compile(r"\S+")


def tokens(line: str) -> list[tuple[int, str]]:
    return [(m.start(), m.group()) for m in _TOKEN.finditer(line)]


# ---- values --------------------------------------------------------------


def _ip_prefix_ok(s: str) -> bool:
    parts = s.split(".")
    if len(parts) > 4:
        return False
    for i, p in enumerate(parts):
        if p == "":
            if i < len(parts) - 1:
                return False
            continue
        if not p.isdigit() or len(p) > 3 or int(p) > 255:
            return False
    return True


def is_ip(s: str) -> bool:
    return bool(re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", s)) and all(int(p) <= 255 for p in s.split("."))


def _range(kind: str) -> tuple[int, int]:
    lo, hi = kind.split(":", 1)[1].split("-")
    return int(lo), int(hi)


def _int_prefix_ok(s: str, lo: int, hi: int) -> bool:
    """Whether some number in [lo, hi] is written starting with `s`."""
    if not s.isdigit():
        return False
    if s[0] == "0":
        return s == "0" and lo == 0
    v, scale = int(s), 1
    while v * scale <= hi:
        if v * scale + scale - 1 >= lo:
            return True
        scale *= 10
    return False


def _good_prefix(s: str, ok) -> int:
    n = 0
    while n < len(s) and ok(s[: n + 1]):
        n += 1
    return n


def split_iface(text: str) -> tuple[str, str]:
    m = re.fullmatch(r"([A-Za-z][A-Za-z_-]*?)\s*([\d/.:]*)", text)
    return (m.group(1), m.group(2)) if m else (text, "")


def iface_type(prefix: str) -> Optional[str]:
    """The modelled interface type an abbreviation names, or None."""
    hits = [t for t in IFACE_TYPES if t.lower().startswith(prefix.lower())]
    return hits[0] if len(hits) == 1 else None


def canonical_iface(name: str) -> Optional[str]:
    """`fa0/0`, `Fa 0/0`, `FastEthernet0/0` → `FastEthernet0/0`."""
    typ, num = split_iface(name.strip())
    full = iface_type(typ) if typ else None
    return f"{full}{num}" if full and num else None


def _accept_iface(
    node: Node, toks: list[tuple[int, str]], i: int, ctx: Ctx
) -> tuple[Optional[str], int, Optional[Error]]:
    """(canonical name, tokens used, error) for an interface at toks[i]."""
    start, text = toks[i]
    typ, num = split_iface(text)
    used = 1
    if not num and re.fullmatch(r"[A-Za-z][A-Za-z_-]*", text) and i + 1 < len(toks):
        if re.fullmatch(r"[\d/.:]+", toks[i + 1][1]):
            num, used = toks[i + 1][1], 2
    full = iface_type(typ)
    if full is None:
        from .ios_words import IFACE_TYPES as REAL

        if any(t.lower().startswith(typ.lower()) for t in REAL):
            return None, 0, Error("unsupported")
        best = max((_common(typ, t) for t in REAL), default=0)
        return None, 0, Error("invalid", start + best)
    num_start = start + len(typ) if used == 1 else toks[i + 1][0]
    if not num:
        return None, 0, Error("incomplete")
    name = f"{full}{num}"
    allowed = set(ctx.ifaces)
    if node.kind == "iface+" and full == "Loopback" and num.isdigit() and int(num) <= LOOPBACK_MAX:
        allowed.add(name)
    if node.kind == "iface0":
        allowed.add("Null0")
    if node.kind == "ifacep":
        allowed = {n for n in allowed if not n.startswith(("Loopback", "Null"))}
    if name in allowed:
        return name, used, None
    return None, 0, Error("invalid", num_start)


def _common(a: str, b: str) -> int:
    n = 0
    while n < len(a) and n < len(b) and a[n].lower() == b[n].lower():
        n += 1
    return n


def _accept(node: Node, toks: list[tuple[int, str]], i: int, line: str, ctx: Ctx):
    """Whether value `node` takes toks[i]: (value, tokens used, error)."""
    start, text = toks[i]
    k = node.kind
    if k in ("ip", "mask"):
        return (text, 1, None) if is_ip(text) else (None, 0, Error("invalid", start + _good_prefix(text, _ip_prefix_ok)))
    if k.startswith("int:"):
        lo, hi = _range(k)
        if text.isdigit() and lo <= int(text) <= hi and (text == "0" or text[0] != "0"):
            return text, 1, None
        return None, 0, Error("invalid", start + _good_prefix(text, lambda s: _int_prefix_ok(s, lo, hi)))
    if k in ("word", "host"):
        return text, 1, None
    if k == "line":
        return line[start:].rstrip(), len(toks) - i, None
    if k.startswith("iface"):
        return _accept_iface(node, toks, i, ctx)
    raise ValueError(k)


# ---- matching --------------------------------------------------------------


def _choices(node: Node, used: set[str]) -> list[Node]:
    return list(node.children) + [o for o in node.opts if o.word not in used]


def _step(node: Node, holder: Optional[Node], used: set[str], toks, i: int, line: str, ctx: Ctx):
    """The next node for toks[i]: (node, value, tokens used) or an Error."""
    start, text = toks[i]
    low = text.lower()
    cands = _choices(node, used)
    keywords = [c for c in cands if not c.kind]
    others = node.others | (holder.others if holder is not None else frozenset())
    exact = [c for c in keywords if c.word.lower() == low]
    if exact:
        return exact[0], exact[0].word, 1
    hits = [c for c in keywords if c.word.lower().startswith(low)]
    other_hits = [w for w in others if w.lower().startswith(low) and w not in {c.word for c in keywords}]
    if len(hits) == 1 and not other_hits:
        return hits[0], hits[0].word, 1
    show = next((c for c in hits if c.word == "show"), None)
    if show is not None:
        # IOS reads any abbreviation of `show` as `show`.
        return show, show.word, 1
    if len(hits) + len(other_hits) > 1 and hits:
        return Error("ambiguous", start)
    if other_hits and any(w.lower() == low for w in other_hits) or (other_hits and not hits):
        values = [c for c in cands if c.kind and c.kind not in ("word", "host", "line")]
        if not values:
            return Error("unsupported", start)
    first_err: Optional[Error] = None
    for c in cands:
        if not c.kind:
            continue
        value, n, err = _accept(c, toks, i, line, ctx)
        if err is None:
            return c, value, n
        if err.kind == "unsupported":
            return err
        if first_err is None or (err.kind == "invalid" and first_err.kind == "invalid" and err.pos > first_err.pos):
            first_err = err
    if other_hits:
        return Error("unsupported", start)
    if first_err is not None and first_err.kind == "incomplete":
        return first_err
    words = [c.word for c in keywords] + list(others)
    best = max((_common(text, w) for w in words), default=0)
    if first_err is not None:
        best = max(best, first_err.pos - start)
    if node.closed or first_err is not None or (holder is not None and holder.closed):
        return Error("invalid", start + best)
    return Error("unsupported", start)


PIPE_KINDS = ("begin", "count", "exclude", "include", "section")
PIPE_OTHERS = ("append", "format", "redirect", "tee")


def _pipe(line: str, at: int) -> Pipe | Error:
    rest = tokens(line[at + 1 :])
    if not rest:
        return Error("incomplete")
    word = rest[0][1].lower()
    kinds = [k for k in PIPE_KINDS if k.startswith(word)]
    if len(kinds) != 1:
        if any(k.startswith(word) for k in PIPE_OTHERS):
            return Error("unsupported", at)
        return Error("ambiguous" if kinds else "invalid", at + 1 + rest[0][0])
    if len(rest) < 2:
        return Error("incomplete")
    return Pipe(kinds[0], line[at + 1 + rest[1][0] :].strip())


def match(root: Node, line: str, ctx: Ctx = Ctx()) -> Match | Error:
    toks = tokens(line)
    m = Match()
    node, holder, used = root, None, set()
    i = 0
    while i < len(toks):
        start, text = toks[i]
        if text.startswith("|") and node.pipe and node.runs:
            p = _pipe(line, start)
            if isinstance(p, Error):
                return p
            m.pipe = p
            return m
        res = _step(node, holder, used, toks, i, line, ctx)
        if isinstance(res, Error):
            return res
        nxt, value, n = res
        if holder is not None and nxt in holder.opts:
            node = holder
        if nxt in node.opts:
            used.add(nxt.word)
        m.path.append((nxt, value))
        i += n
        if nxt.opts:
            holder = nxt
        node = nxt
        if holder is not None and (node.kind or nxt in holder.opts) and not node.children and node is not holder:
            node = holder
    if not node.runs:
        return Error("incomplete", len(line))
    return m


def run_pipe(pipe: Optional[Pipe], text: str) -> str:
    if pipe is None:
        return text
    try:
        rx = re.compile(pipe.pattern)
    except re.error:
        rx = re.compile(re.escape(pipe.pattern))
    lines = text.split("\n")
    if pipe.kind == "include":
        return "\n".join(ln for ln in lines if rx.search(ln))
    if pipe.kind == "exclude":
        return "\n".join(ln for ln in lines if not rx.search(ln))
    if pipe.kind == "begin":
        for n, ln in enumerate(lines):
            if rx.search(ln):
                return "\n".join(lines[n:])
        return ""
    if pipe.kind == "count":
        return f"Number of lines which match regexp = {sum(1 for ln in lines if rx.search(ln))}"
    out: list[str] = []
    section: list[str] = []
    for ln in lines + [""]:
        if ln[:1] not in (" ", ""):
            if section and any(rx.search(s) for s in section):
                out += section
            section = [ln]
        elif section and ln:
            section.append(ln)
    return "\n".join(out)


# ---- help ------------------------------------------------------------------


def _rows(node: Node, holder: Optional[Node], used: set[str], ctx: Ctx) -> list[tuple[str, str]]:
    cands = _choices(node, used)
    values: list[tuple[str, str]] = []
    for c in cands:
        if c.kind.startswith("iface"):
            types = ["FastEthernet", "GigabitEthernet"]
            types += [] if c.kind == "ifacep" else ["Loopback"] + (["Null"] if c.kind == "iface0" else [])
            values += [(t, IFACE_TYPES[t]) for t in types if any(i.startswith(t) for i in ctx.ifaces) or t in ("Loopback", "Null")]
        elif c.kind:
            values.append((c.word, c.help))
    keywords = sorted((c.word, c.help) for c in cands if not c.kind and not c.hidden)
    rows = [r for r in values if not r[0][:1].islower()] + keywords + [r for r in values if r[0][:1].islower()]
    if node.pipe and node.runs:
        rows.append(("|", "Filter the output"))
    if node.runs or (holder is not None and node is holder):
        rows.append(("<cr>", ""))
    return rows


def format_rows(rows: list[tuple[str, str]]) -> str:
    width = max((len(w) for w, h in rows if h), default=0) + 2
    lines = [f"  {w.ljust(width)}{h}" if h else f"  {w}" for w, h in rows]
    return "\n".join(lines) + "\n"


def format_words(words: list[str]) -> str:
    """A partial word's completions, four to a row as IOS lists them."""
    cols = 4
    grid = [words[i : i + cols] for i in range(0, len(words), cols)]
    widths = [max(len(r[c]) for r in grid if c < len(r)) + 2 for c in range(min(cols, len(words)))]
    lines = ["".join(w.ljust(widths[c]) if c < cols - 1 else w for c, w in enumerate(r)) for r in grid]
    return "\n".join(lines) + "\n"


def help_text(root: Node, text: str, ctx: Ctx = Ctx()) -> str:
    """What `?` prints after `text`."""
    toks = tokens(text)
    partial = bool(toks) and not text[-1:].isspace()
    done = toks[:-1] if partial else toks
    node, holder, used = root, None, set()
    i = 0
    while i < len(done):
        if done[i][1].startswith("|") and node.pipe and node.runs:
            if i == len(done) - 1 and not partial:
                return format_rows([(k, PIPE_HELP[k]) for k in PIPE_KINDS])
            return format_rows([("LINE", "Pattern to match")])
        res = _step(node, holder, used, done, i, text, ctx)
        if isinstance(res, Error):
            return "% Unrecognized command\n" if res.kind != "ambiguous" else f'% Ambiguous command:  "{text.strip()}"\n'
        nxt, _, n = res
        if holder is not None and nxt in holder.opts:
            node = holder
        if nxt in node.opts:
            used.add(nxt.word)
        i += n
        if nxt.opts:
            holder = nxt
        node = nxt
        if holder is not None and (node.kind or nxt in holder.opts) and not node.children and node is not holder:
            node = holder
    if not partial:
        rows = _rows(node, holder, used, ctx)
        return format_rows(rows) if rows else "% Unrecognized command\n"
    word = toks[-1][1].lower()
    cands = _choices(node, used)
    words = sorted(c.word for c in cands if not c.kind and not c.hidden and c.word.lower().startswith(word))
    for c in cands:
        if c.kind.startswith("iface"):
            words += [t for t in IFACE_TYPES if t.lower().startswith(word)]
    return format_words(words) if words else "% Unrecognized command\n"


PIPE_HELP = {
    "begin": "Start at the first matching line",
    "count": "Count the matching lines",
    "exclude": "Hide the matching lines",
    "include": "Show only the matching lines",
    "section": "Show matching lines with their sub-lines",
}


def ipv4(text: str) -> ipaddress.IPv4Address:
    return ipaddress.IPv4Address(text)
