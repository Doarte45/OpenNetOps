# Changelog

Notable changes for people using OpenNetOps. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0, so minor versions may
break things).

Add your change under **Unreleased** in the same pull request. To release,
rename that heading to the new version and date, add a fresh empty
Unreleased section, and push the tag: the release notes are that version's
section followed by `docs/ALPHA.md`.

## [Unreleased]

## [0.1.0-alpha.1]

First public alpha.

### Added

- Topology editor: palette, Links with interface auto-naming, inspector,
  annotations, undo/redo, copy/paste, automatic layout, a light theme, and
  `.gns3` import.
- GNS3 server integration: open a project from a GNS3 server, detect each
  Device's OS, start/stop/reload Nodes, and keep edits in sync both ways.
- Agent chat that can list Devices, run `show` and `config` Batches (every
  `config` Batch needs your Approval), and edit the Topology.
- A Simulator for VyOS (including OSPF) and VPCS Devices, so the example
  Topology works offline with no lab.
- Terminal sessions on SSH, GNS3 console and Simulated devices.
- Credential Vault (encrypted with a master password), operation history,
  saved chats, and model selection across OpenRouter models.
- Windows installer and portable exe; Linux AppImage and `.deb`.
