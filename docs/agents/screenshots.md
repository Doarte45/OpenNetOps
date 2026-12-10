# Screenshots for pull requests

A pull request that changes what users see shows it: an after screenshot of
each visible change, plus a before screenshot for a visual bug fix. Take the
before shot first, while the bug is still in the code. A new feature has no
before.

## Capture

`app/scripts/screenshot.mjs` runs the built app under Xvfb (Linux) with a
fresh, empty profile and drives it over the Chrome DevTools Protocol. From
`app/`:

```bash
npm run build                                # start runs what's in out/
node scripts/screenshot.mjs start
node scripts/screenshot.mjs eval '[...document.querySelectorAll("button")].find(b => b.textContent.includes("Open example topology")).click()'
node scripts/screenshot.mjs shot /path/to/after-settings.png
node scripts/screenshot.mjs stop             # always, even after a failure
```

`eval` runs any JavaScript in the window (await a Promise to wait for
something) and prints the result. Use it to click and type your way to the
state you want to show; list the buttons on screen with
`[...document.querySelectorAll("button")].map(b => b.textContent.trim())`.
The window is 1280×800. Rebuild and restart after changing code.

Name files for what they show, in letters, digits, `.`, `_` and `-`:
`before-titlebar-overlap.png`, `after-titlebar-overlap.png`.

## What may be on screen

The repo is public and published images can't be taken back. Show sample
data only: the example topology (**Open example topology**, the Simulated
network in `samples/Setup.onops`) or Devices you made up. The fresh profile
keeps the user's saved GNS3 server, username and Vault out of the window;
keep it that way and leave the user's GNS3 lab out of screenshots.

Before publishing, open every image and check it shows no IP address,
hostname, username, credential or file path from a real machine. If the
change can only be shown against the real lab, ask the user.

## Publish

From the repo root, once the pull request exists:

```bash
scripts/pr-asset.sh <pr-number> before-x.png after-x.png
```

It commits the images to `pr-<number>/` on the `pr-assets` branch (never
merged into main) and prints one Markdown image line per file, linked to that
commit. Add them to the testing or evidence section of the pull request body.
