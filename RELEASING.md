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
   `.deb`, and creates a **draft** GitHub Release whose notes are the
   version's changelog section followed by [docs/ALPHA.md](docs/ALPHA.md).
   Versions with a `-` (`-alpha.N`, `-beta.N`) are marked as pre-releases.
6. Install a build or two from the draft and smoke-test them: the app starts,
   the sidecar comes up, a simulated Topology runs. Then click **Publish
   release** on GitHub.

   Publishing ships it: every installed copy checks GitHub at startup and
   every 6 hours (unless the user turned that off) and offers the update,
   which it downloads when the user clicks Update
   (`app/electron/appUpdater.ts`). The release's `latest.yml`,
   `latest-linux.yml` and `latest-portable.yml` are how installs find and
   verify it, so don't remove them from a release. A stable install is only
   offered stable releases; an alpha or beta install is offered the newest
   alpha, beta or stable one. Drafts are never offered.

### First release with auto-update (one-time check)

The updater can only be tested from a release that already has it. Do this
once, with the first two releases after it merged, then delete this section:

1. Publish **alpha.2**, the first release with the updater. Install it four
   ways: the Windows installer, the portable `.exe` (in a folder of its own),
   the AppImage and the `.deb`.
2. Cut **alpha.3**, smoke-test its draft, and publish it.
3. In each alpha.2 install: **Help → Check for updates** offers alpha.3;
   **Update** shows the download; the app restarts into alpha.3 by itself
   (the `.deb` asks for your password first). Help shows the new version.
4. The portable folder holds only `OpenNetOps-<alpha.3>-portable.exe`.
5. Also try once: Update while a State check runs (when the download
   finishes, **Restart to update** stays disabled with the reason; once the
   check ends, click it, as the app won't restart on its own), with a Terminal
   session open (it asks), and Cancel mid-download.

If the release build fails, fix it with a normal PR, then cut the next
version. Don't move or reuse a tag that's been pushed.

## Versions

Versions follow [Semantic Versioning](https://semver.org/): `X.Y.Z`, with an
optional `-alpha.N` or `-beta.N` pre-release. There are no `-rc.N` versions:
the app updater (electron-updater) only ever moves an rc build to another rc,
never to the stable release after it, so go from the last beta straight to
stable. Python spells the same version the PEP 440 way (`0.1.0-alpha.2` is
`0.1.0a2`); `scripts/release.sh` handles that. Before 1.0, a minor bump may
break things.

## Test builds

To build installers from `main` (or any branch) without releasing, run the
`release` workflow by hand from the Actions tab. The builds are attached to
the run as artifacts and nothing is published.

### Building locally

```sh
cd app   # PyInstaller comes with the backend's `uv sync --all-extras`
npm run dist        # Windows: freeze sidecar + build app + installers
npm run dist:app    # Windows: same, reusing the last sidecar build
npm run dist:linux  # Linux: freeze sidecar + AppImage + .deb
```

Each build has to run on its own OS, since the sidecar is frozen natively.
Output goes to `app/dist/`: on Windows an NSIS per-user installer
(`OpenNetOps-Setup-<version>.exe`) and a portable exe; on Linux an AppImage
and a `.deb`. The version comes from `app/package.json`. Builds are unsigned
(see `docs/ALPHA.md` for what testers will see).

In a packaged build the sidecar is a PyInstaller one-folder executable, so
users don't need Python (see `backend/README.md`). electron-builder copies
`backend/dist/opennetops-backend/` to `<resources>/backend`, and `main.ts`
runs it from there when `app.isPackaged`; in dev it runs
`python -m opennetops_backend.main` from `backend/.venv`. Packaged builds log
main-process and sidecar output to `<userData>/logs/main.log`
(**Help → Open logs folder**).

The app icon is `app/build/icon.svg`. After editing it, run `npm run icon` in
`app/` to regenerate `icon.png`, which electron-builder turns into the `.ico`.

### Turning updates off

Start the app with `OPENNETOPS_DISABLE_UPDATES=1` (for example on a managed
or air-gapped machine) and it never contacts GitHub. The portable `.exe`
updates to the new version's file name in the same folder and deletes the
old one, so a shortcut or pin to the old file has to be made again.

## Fixing an old release

Not needed yet. When a fix has to ship for an old version while `main` has
moved on, branch `release/X.Y` from that version's tag, cherry-pick the fix,
and tag the patch release from that branch.
