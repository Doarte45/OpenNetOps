# Contributing to OpenNetOps

Thanks for helping. Bug reports, fixes, new vendor support and docs are all
welcome. For anything bigger than a small fix, open an issue first so we can
agree on the approach before you put time into it.

By contributing you agree that your work is released under the
[MIT license](LICENSE). Please follow the [code of conduct](CODE_OF_CONDUCT.md).
Report security problems privately as described in [SECURITY.md](SECURITY.md),
not in public issues.

## Set up

You need [Node.js](https://nodejs.org/) 22, Python 3.11+ and
[uv](https://docs.astral.sh/uv/).

```sh
cd backend && uv sync --all-extras   # sidecar venv from uv.lock
cd ../app && npm install             # also turns on the repo's git hooks
npm run dev                          # starts the app and the sidecar
```

To try the agent without real devices, use **File → Open example topology**
and click **Cancel** when asked to unlock credentials: its Devices are
simulated and need none. See
`samples/README.md`.

**Test against lab devices only.** The agent runs real commands over SSH or
telnet. Use GNS3, simulated devices or a lab you can break, never production
gear.

The domain words (Topology, Device, Vault, ...) are defined in
[GLOSSARY.md](GLOSSARY.md). Please use them as written there in code, docs
and issues.
The reasons behind the bigger design choices (the Python sidecar, the LLM
proxy, the `.onops` format, the Simulator, ...) are recorded as short
decision records in [docs/adr/](docs/adr/). If your change reverses one,
say so in the PR.

## Checks

`scripts/check.sh` is the single definition of passing. It runs typecheck,
ESLint, import-boundary checks, a file-size budget, the lockfile check, ruff,
vitest and pytest. It also refuses to commit logs, Vault (`.enc`) and `.env`
files or anything over 1 MB, and scans for secrets with
[gitleaks](https://github.com/gitleaks/gitleaks) when it's installed (CI always
runs it, so installing it locally just catches a leak sooner). The git hooks
run it for you (`--fast` on commit, full on push), and CI runs it on every
pull request. A pull request that changes only docs (`*.md`, `docs/`) or the
project site skips the app checks in CI and gets only the forbidden-file and
secret checks (`--repo`); the list is in `scripts/ci-changes.sh`. Changes to
the site, or to the app files it uses, also run the `site` job (type check and
build).

```sh
scripts/check.sh          # full
scripts/check.sh --fast   # quick subset
scripts/check.sh --repo   # forbidden files and secret scan only
```

Don't bypass the hooks with `--no-verify`; fix what they report.

Several checks are **ratchets**: existing violations are recorded in a
baseline and new ones fail. When one fails on your change, change the code,
not the baseline:

| Check | Baseline | If it fails | After removing old violations |
| --- | --- | --- | --- |
| ESLint | `app/eslint-suppressions.json` | fix the new `any`, `alert()` or hook issue | `npm run lint:prune` in `app/` |
| File size | `.size-budget.json` | split the file (new files stay ≤ 500 lines) | `node scripts/size-budget.mjs --tighten` |
| Import boundaries | `app/dependency-cruiser-known-violations.json` | no cycles; `agent/`, `editor/`, `gns3/`, `stateCheck/` don't import each other, so shared code goes in `src/lib` or `src/types` | `npm run deps:baseline` in `app/` |
| Python lock | `backend/uv.lock` | run `uv lock` in `backend/` after editing `pyproject.toml`, and commit both | |

Commit a tightened baseline together with the change that earned it. Raising
a baseline needs a maintainer's agreement, so explain why in the PR.

## Pull requests

- Keep each PR to one change, and add or update tests for it.
- Write commit messages that say what changed and why, in the imperative
  ("Add Junos interface parsing", not "added stuff").
- Describe how you tested it. For device-facing changes, name the vendor and
  OS version you tried it on.
- If the change alters what the user sees, a screenshot helps.
- If users will notice the change, add a line under **Unreleased** in
  [CHANGELOG.md](CHANGELOG.md). The `changelog` check fails a PR that changes
  app or backend code without one; for a change users won't notice (a
  refactor, tests, tooling), the author (you or your agent) adds the
  `no-changelog` label instead; the Claude review still flags a missing entry
  for a change users will notice, label or not.
- PRs are squash-merged into `main` once CI passes. How `main` becomes a
  release is in [RELEASING.md](RELEASING.md).

## AI coding agents

`AGENTS.md` (and `CLAUDE.md`, which points to it) and `.claude/` hold the
instructions and hooks for AI coding agents working in this repo. You don't
need them to contribute, but AI-assisted PRs are held to the same checks.
