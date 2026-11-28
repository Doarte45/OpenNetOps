#!/usr/bin/env bash
# Claude Code Stop hook: the agent may not finish while scripts/check.sh --fast
# fails. Exit 2 feeds the failure (stderr) back to the agent to fix.
# After 3 consecutive blocked stops in one session it lets the agent stop and
# tells the user instead, so an unfixable environment problem can't loop forever.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
input="$(cat)"
session="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1] or "{}").get("session_id","default"))' "$input" 2>/dev/null || echo default)"
counter="${TMPDIR:-/tmp}/opennetops-stop-check-${session//[^A-Za-z0-9_-]/_}"

if output="$(bash "$ROOT/scripts/check.sh" --fast 2>&1)"; then
  rm -f "$counter"
  exit 0
fi

blocks=$(( $(cat "$counter" 2>/dev/null || echo 0) + 1 ))
echo "$blocks" > "$counter"
if (( blocks > 3 )); then
  rm -f "$counter"
  echo '{"systemMessage": "scripts/check.sh --fast still fails after 3 attempts; stopping anyway. Run it to see the failures."}'
  exit 0
fi

{
  echo "scripts/check.sh --fast failed. Fix these before finishing (do not bypass or weaken the checks):"
  echo "$output"
} >&2
exit 2
