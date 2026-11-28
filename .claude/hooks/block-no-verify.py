#!/usr/bin/env python3
"""Claude Code PreToolUse hook (Bash): block commands that skip git hooks.

Blocks `git commit` / `git push` with --no-verify (or an unambiguous prefix
of it) or -n (also inside short-flag clusters like -nm), and any attempt to
point core.hooksPath elsewhere. Exit 2 blocks the call; stderr tells the agent why.
"""

import json
import re
import shlex
import sys

# Short options of `git commit` that take a value, so the rest of a cluster
# (and possibly the next token) is that value, not more flags.
COMMIT_VALUE_FLAGS = set("mFCctS")
SEPARATORS = {";", "&&", "||", "|", "&", "(", ")", "\n"}


HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1([^\n]*)\n.*?\n[ \t]*\2[ \t]*(?=\n|$)", re.S)


def segments(command: str):
    # Heredoc bodies are data (often commit messages), not shell syntax.
    command = HEREDOC.sub(lambda m: m.group(3), command).replace("\n", " ; ")
    lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|()")
    lexer.whitespace_split = True
    current: list[str] = []
    for tok in lexer:
        if tok in SEPARATORS or set(tok) <= set(";&|()"):
            if current:
                yield current
            current = []
        else:
            current.append(tok)
    if current:
        yield current


def skips_hooks(args: list[str], sub: str) -> bool:
    skip_next = False
    for tok in args:
        if skip_next:
            skip_next = False
            continue
        if tok == "--":
            break
        name = tok.split("=", 1)[0]
        if len(name) >= 6 and "--no-verify".startswith(name):
            return True
        if tok.startswith("-") and not tok.startswith("--") and len(tok) > 1:
            for i, ch in enumerate(tok[1:]):
                if ch == "n":
                    return True
                if sub == "commit" and ch in COMMIT_VALUE_FLAGS:
                    skip_next = i == len(tok) - 2  # value is the next token
                    break
    return False


def reason(command: str) -> str | None:
    for seg in segments(command):
        while seg and "=" in seg[0] and not seg[0].startswith("-"):
            seg = seg[1:]  # env assignments: FOO=1 git ...
        if not seg or seg[0].rsplit("/", 1)[-1] != "git":
            continue
        i = 1
        while i < len(seg) and seg[i].startswith("-"):
            opt = seg[i]
            value = seg[i + 1] if i + 1 < len(seg) else ""
            if opt == "-c" and value.lower().startswith("core.hookspath"):
                return "overriding core.hooksPath skips the repo's git hooks"
            i += 2 if opt in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
        if i >= len(seg):
            continue
        sub, rest = seg[i], seg[i + 1:]
        if sub == "config" and any(a.lower() == "core.hookspath" for a in rest):
            if rest[-1].lower() != "core.hookspath" and rest[-1] != ".githooks" or "--unset" in rest:
                return "changing core.hooksPath disables the repo's git hooks"
        if sub in ("commit", "push") and skips_hooks(rest, sub):
            return f"`git {sub}` with --no-verify/-n skips the repo's git hooks"
    return None


def main() -> int:
    try:
        payload = json.load(sys.stdin)
        command = payload.get("tool_input", {}).get("command", "")
    except Exception:
        return 0  # never break the tool on a malformed payload
    try:
        why = reason(command)
    except ValueError:  # unparseable shell (e.g. unbalanced quotes): be conservative
        why = "--no-verify in a git command" if re.search(r"\bgit\b[\s\S]*--no-verify", command) else None
    if why:
        print(
            f"Blocked: {why}. Hooks are how this repo enforces scripts/check.sh. "
            "Fix what the hook reports and commit/push normally.",
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
