# Agent guide

Domain terms (Topology, Device, Vault, ...) are defined in `GLOSSARY.md`; use them as written there.

## Testing in GNS3

Refer to @gns3.md

## Pull requests

Opening a pull request: follow `docs/agents/pull-requests.md` to its end. A pull request is done when its checks are green and every `claude-review` finding is fixed or answered, so the work continues after you open it.

Fixing a visual bug: take the before screenshot (`docs/agents/screenshots.md`) before you edit any code.

## Done means `scripts/check.sh` passes

Run `scripts/check.sh` (full) before you finish and fix every failure it names. Git hooks run it too: `--fast` on commit, full on push. Hooks are the repo's guardrail, so commit and push with them on; when one fails, fix the cause it reports.

The checks are ratchets over existing debt: old violations are baselined, new ones fail. When a check fails on your change, change the code, not the baseline:

- **ESLint** (`app/eslint-suppressions.json`): fix the new `any` / `alert()` / hook issue. After removing old violations, run `npm run lint:prune` in `app/`.
- **File size** (`.size-budget.json`): budgeted files only shrink and other files stay ≤ 500 lines, so split the file. After shrinking one, run `node scripts/size-budget.mjs --tighten`.
- **Import boundaries** (`app/dependency-cruiser-known-violations.json`): no import cycles, and `agent/`, `editor/`, `gns3/`, `stateCheck/` don't import each other; put shared code in `src/lib` or `src/types`. After removing a known one, run `npm run deps:baseline` in `app/`.
- **Python lock** (`backend/uv.lock`): after editing dependencies in `backend/pyproject.toml`, run `uv lock` in `backend/` and commit both.

Commit tightened baselines with the change that earned them. Raising a baseline is a human decision; ask first.
