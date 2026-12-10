# Security policy

OpenNetOps stores device credentials and lets an LLM agent run commands on
real network equipment, so security reports matter here more than for a
typical desktop app. Thank you for taking the time to send one.

## Reporting a vulnerability

**Please don't open a public issue for security problems.**

Report it privately through GitHub instead: go to the repository's
**Security** tab and choose **Report a vulnerability**. Only the maintainers
can see the report.

Please include:

- what an attacker can do, and what they need first (local access, a crafted
  `.onops` or `.gns3` file, a malicious device or GNS3 server, a prompt
  injected through device output, ...)
- steps to reproduce, or a proof of concept
- the version (`app/package.json`) or commit you tested, and your OS

You should get a reply within a week. Once a fix is ready, we'll agree a
disclosure date with you and credit you in the release notes unless you'd
rather stay anonymous.

## Supported versions

OpenNetOps is in alpha. Fixes go into the latest release only.

## App updates

Installed copies update themselves from this repository's GitHub Releases
(`app/electron/appUpdater.ts`). A downloaded update is checked against the
sha512 in the `latest*.yml` file of the same release, which catches a
corrupted or swapped download but not a malicious release: the builds are not
code-signed, so whoever can publish a release here can ship code to every
install. Releases are published by hand from a draft, by the workflow's
publish job, which runs no project code and uses pinned Actions. Signing the
Windows builds (and having the updater check the signature) is planned before
1.0.

To turn updates off, see "Updates" in the README.

## In scope

These are especially worth reporting:

- reading or decrypting the **Vault** (the credential store) or the stored
  OpenRouter key without the master password or OS keyring
- running config-mode commands on a **Device** without the in-UI approval
- reaching the local sidecar (FastAPI) from another process or a web page
  without its per-session token
- code execution or file access from opening an `.onops` or `.gns3` file, or
  from data returned by a device or GNS3 server
- the agent breaking out of its tools, for example through prompt injection
  in device output
- the app installing an update that isn't the published release's build

## Out of scope

- What the agent does after you approved it. Approving a config batch runs
  it; review batches before approving them.
- Problems in OpenRouter, GNS3 or the network devices themselves.
- Unsigned builds triggering SmartScreen or antivirus warnings (see
  `docs/ALPHA.md`).
