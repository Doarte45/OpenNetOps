"""Help on a Simulated device's command line: each front end declares the
commands it answers as a tree of `Cmd`, and its help (VPCS's `?` / `help`,
VyOS's `?` key) is printed from that tree, so help lists only what the
Simulator really answers.

Every front end must declare `HELP`: mode name → (tree, the Terminal state
that puts a session in that mode). tests/test_sim_help.py runs every command
the trees list and fails if the Simulator answers one as unsupported.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterator, Optional

# Closes a top-level help list: help shows only what the Simulator answers.
MORE = "% [simulated] only the commands above are simulated so far; more are coming."

_SGR = re.compile(r"\x1b\[[0-9;]*m")


@dataclass(frozen=True)
class Cmd:
    """One word of a command, and the words that may follow it."""

    # A keyword, or a placeholder for a value in angle brackets: <x.x.x.x>.
    word: str
    help: str = ""
    children: tuple["Cmd", ...] = ()
    # The words up to and including this one are a whole command.
    runs: bool = False
    # For a placeholder: a value the help test types in its place.
    example: str = ""
    # VPCS: the arguments shown after the word in the top-level list, and
    # what `<command> ?` prints.
    args: str = ""
    syntax: str = ""
    # VyOS configuration mode: the marker before the word ("+>" a tag node,
    # "+ " a multi-valued leaf, " >" a node), and the rows a placeholder
    # shows as (word, help).
    mark: str = "  "
    rows: tuple[tuple[str, str], ...] = ()

    @property
    def placeholder(self) -> bool:
        return self.word.startswith("<")

    def child(self, word: str) -> Optional["Cmd"]:
        """The child a typed word selects: a keyword first, else a value."""
        for c in self.children:
            if c.word == word:
                return c
        return next((c for c in self.children if c.placeholder), None)


def find(root: Cmd, words: list[str]) -> Optional[Cmd]:
    node: Optional[Cmd] = root
    for w in words:
        node = node.child(w) if node else None
    return node


def commands(root: Cmd) -> Iterator[str]:
    """Every whole command the tree lists, placeholders filled with their
    examples."""

    def walk(node: Cmd, words: tuple[str, ...]) -> Iterator[str]:
        for c in node.children:
            line = words + (c.example if c.placeholder else c.word,)
            if c.runs:
                yield " ".join(line)
            yield from walk(c, line)

    yield from walk(root, ())


def plain(text: str) -> str:
    """Text without bold/underline codes, for an Operation's output."""
    return _SGR.sub("", text)
