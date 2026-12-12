# Pull requests

A pull request is done when its checks are green and every finding from the
`claude-review` check is fixed or answered. Opening it is the midpoint. Work
through the steps in order.

## 1. Before opening

1. **Changelog.** If users will notice the change, add a line under
   `## [Unreleased]` in `CHANGELOG.md`, under `### Added`, `### Changed` or
   `### Fixed`. Write it for someone using the app: what they can now do or
   what stopped going wrong, not which files moved. Internal-only changes
   (refactors, tests, CI, tooling) get the `no-changelog` label in step 2
   instead. The `changelog` check enforces this; preview it with
   `git diff --name-only origin/main... | scripts/changelog-gate.sh`.
2. **Screenshots.** If users can see the change, capture the after screenshots
   now ([screenshots.md](screenshots.md)). A visual bug fix also needs the
   before screenshot, taken before you edited any code.
3. **Sync with main.** `git fetch origin && git merge origin/main`, resolving
   conflicts as in step 3, then `scripts/check.sh`.

## 2. Open it

Open it ready for review: `claude-review` skips drafts. Write the body with
the user's pull request skill if one is loaded, otherwise from
`.github/pull_request_template.md`. Then:

- Internal-only: `gh pr edit <n> --add-label no-changelog`.
- Screenshots: `scripts/pr-asset.sh <n> <image>...` publishes them and prints
  Markdown; add it to the body's testing or evidence section with
  `gh pr edit <n> --body-file`. No visible change: write "No visible change"
  there instead.

## 3. Review rounds

Wait until every check on the head commit has finished: `claude-review`,
`changelog`, and CI's `check` and `windows`. Use your harness's pull request
watch if it has one, otherwise `gh pr checks <n> --watch`. Then collect
everything outstanding:

- **Review**: the summary comment (`gh pr view <n> --comments`) holds the
  verdict and findings; the inline ones are at
  `gh api repos/{owner}/{repo}/pulls/<n>/comments`.
- **CI**: `gh pr checks <n>`, and `gh run view <run-id> --log-failed` for a
  failure.
- **Conflicts**: `gh pr view <n> --json mergeable` says `CONFLICTING`. CI
  doesn't run on a pull request with conflicts, so resolve these first.

Address all of it in **one push**, which is one round:

- A finding you agree with: fix it.
- A finding you disagree with: reply on its inline comment saying why
  (`gh api repos/{owner}/{repo}/pulls/<n>/comments/<id>/replies -f body=...`).
  Leave the thread open for the user to resolve.
- A CI failure: fix the cause, as with a local `scripts/check.sh` failure.
- Conflicts: `git merge origin/main`, never rebase or force-push (main
  squash-merges, so merge commits vanish anyway). In `CHANGELOG.md` keep both
  sides' entries. A conflict that needs a judgement about behaviour is not
  yours to settle: stop and ask the user.

Each push triggers a fresh review; wait for it and repeat. Stop when one of
these holds:

- the verdict is "looks good" and every check passes;
- every remaining finding is one you answered with a disagreement;
- you have pushed 2 rounds since opening. Wait for the review of the second
  push, then stop without fixing further.

If `claude-review` fails, is cancelled, or hasn't started 30 minutes after the
push, stop there rather than re-running it.

## 4. Report

Tell the user: the pull request link, what each round fixed, the findings you
disagreed with and why, and anything still open (a finding, a failing check,
a conflict, a review that never came).
