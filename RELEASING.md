# Releasing

OpenNetOps uses trunk-based development. `main` is the only long-lived
branch and is always releasable. A release is a tag on a commit of `main`,
not a merge from another branch.

## Day to day

- Every change is a branch and a pull request into `main`. Nothing is pushed
  to `main` directly.
- PRs are squash-merged once the `check` and `windows` CI jobs pass; the
  squash commit takes the PR's title and description. Merged branches are
  deleted automatically.
- Each PR that changes what users see adds a line under `## [Unreleased]` in
  [CHANGELOG.md](CHANGELOG.md). That section is the draft of the next
  release's notes.
- Merging publishes nothing. `main` piles up changes until someone tags it.

## Cutting a release

Release whenever there's something worth shipping: a finished feature, an
important fix, or a few weeks of smaller changes.

1. From an up-to-date `main`, on a new branch, run:

   ```sh
   scripts/release.sh 0.1.0-alpha.2
   ```

   It turns `## [Unreleased]` into `## [0.1.0-alpha.2] - <today>` under a new
   empty Unreleased heading, and sets the version in `app/package.json`,
   `app/package-lock.json`, `backend/pyproject.toml` and `backend/uv.lock`.
   It refuses if the tree is dirty, the version or tag already exists, or
   Unreleased is empty.
2. Read the new changelog section as a user would, tidy it, and open a PR
   titled `Release v0.1.0-alpha.2`.
3. Squash-merge it once CI passes.
4. Tag the merge commit and push the tag:

   ```sh
   git switch main && git pull
   git tag -a v0.1.0-alpha.2 -m "v0.1.0-alpha.2"
   git push origin v0.1.0-alpha.2
   ```

5. The tag starts [release.yml](.github/workflows/release.yml). It runs the
   checks again, builds the Windows installers and the Linux AppImage and
   `.deb`, and publishes a GitHub Release whose notes are the version's
   changelog section followed by [docs/ALPHA.md](docs/ALPHA.md). Versions with
   a `-` (`-alpha.N`, `-beta.N`, `-rc.N`) are marked as pre-releases. Watch
   the run and check the release page when it finishes.

If the release build fails, fix it with a normal PR, then cut the next
version. Don't move or reuse a tag that's been pushed.

## Versions

Versions follow [Semantic Versioning](https://semver.org/): `X.Y.Z`, with an
optional `-alpha.N`, `-beta.N` or `-rc.N` pre-release. Python spells the same
version the PEP 440 way (`0.1.0-alpha.2` is `0.1.0a2`); `scripts/release.sh`
handles that. Before 1.0, a minor bump may break things.

## Test builds

To build installers from `main` (or any branch) without releasing, run the
`release` workflow by hand from the Actions tab. The builds are attached to
the run as artifacts and nothing is published.

## Fixing an old release

Not needed yet. When a fix has to ship for an old version while `main` has
moved on, branch `release/X.Y` from that version's tag, cherry-pick the fix,
and tag the patch release from that branch.
