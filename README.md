<p align="center">
  <img src="app/build/icon.png" alt="" width="96" height="96">
</p>

<h1 align="center">OpenNetOps</h1>

<p align="center">
  A desktop app where you and an AI agent design a network Topology and operate
  its Devices. Every config change needs your approval, and every command is
  recorded.
</p>

<p align="center">
  <a href="https://github.com/Doarte45/OpenNetOps/releases/latest"><b>Download</b></a> ·
  <a href="docs/ALPHA.md">Alpha notes</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<!-- The site's hero shot (site/scripts/capture-screenshots.mjs), in the reader's theme. -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/screenshots/hero-dark.webp">
  <img alt="OpenNetOps: the agent fixed a missing route on Branch2, and the canvas shows the ping from PC1 now reaching PC4" src="site/src/assets/screenshots/hero-light.webp">
</picture>

- **Topology editor**: draw Nodes and Links, or let the agent build and edit
  the diagram for you. Routers, switches and firewalls, plus end hosts from
  computers and laptops to IP phones, printers and IoT devices. Opens `.gns3`
  files and saves `.onops`.
- **Agent chat**: the agent lists Devices and runs `show` and `config`
  Batches on them. It only gets OpenNetOps' tools, and nothing changes a
  Device until you approve it.
- **Choose your agent**: the built-in agent (any tool-capable OpenRouter
  model), or your own Claude Code, Codex or Antigravity install with its own
  sign-in. OpenNetOps includes no model access: you use your own OpenRouter
  key or plan, with its limits and billing.
- **GNS3 integration**: open a project from a GNS3 server, reach Devices over
  their consoles with no management IPs, start and stop Nodes, and keep edits
  in sync both ways.
- **Simulator**: VyOS, Cisco IOS and VPCS Devices that answer from their
  stored config, with static routes and OSPF, so the example Topology works
  offline with no lab.
- **State checks**: check the live state of your routers (interfaces,
  neighbours, OSPF) and see it on the canvas, with a written summary.
- **Also**: terminal sessions, an encrypted credential Vault, operation
  history, saved chats, and in-app updates.

## Install

Download the Windows installer, portable `.exe`, AppImage or `.deb` from
[Releases](https://github.com/Doarte45/OpenNetOps/releases).
[docs/ALPHA.md](docs/ALPHA.md) covers install warnings and a first run.

Then try **File → Open example topology**, skip the Vault unlock, and ask the
agent "Can PC1 reach PC4? If not, find out why and fix it."

> [!WARNING]
> The agent runs real commands over SSH and telnet. Point it at GNS3, the
> Simulator or a lab you can break, never production gear.

## How it works

```
Electron app (React, agent)  ──HTTP──▶  Python sidecar (FastAPI, netmiko)  ──SSH/telnet──▶  Devices
                                            └──▶  LLM proxy  ──▶  OpenRouter
```

The agent sends structured Batches (`{device, mode, commands[]}`) rather than
scripts. The sidecar looks up each Device's Vendor and credentials and runs
the Batches in parallel. The built-in agent's LLM traffic goes through the
sidecar, which adds the OpenRouter key, so the key never reaches the UI.
The reasons behind these choices are in [docs/adr/](docs/adr/), and the
domain words are defined in [GLOSSARY.md](GLOSSARY.md).

## Develop

Needs Node.js 22, Python 3.11+ and [uv](https://docs.astral.sh/uv/).

```sh
cd backend && uv sync --all-extras
cd ../app && npm install && npm run dev
scripts/check.sh   # everything CI runs; git hooks run it too
```

| Folder     | What's in it                                              |
| ---------- | --------------------------------------------------------- |
| `app/`     | Electron + React app                                      |
| `backend/` | Python sidecar: device executor, Vault, Simulator, LLM proxy |
| `samples/` | The example Topology                                      |
| `site/`    | The project site (Astro, GitHub Pages) and its web demo   |
| `docs/`    | Alpha notes and decision records                          |

[CONTRIBUTING.md](CONTRIBUTING.md) covers the checks and pull requests, and
[RELEASING.md](RELEASING.md) covers builds and releases. Report security
problems as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Bundled third-party code, such as Anthropic's Claude Agent
SDK, keeps its own terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
OpenNetOps is not affiliated with or endorsed by Anthropic.

Cisco and IOS are trademarks of Cisco Systems, Inc.; OpenNetOps is not
affiliated with or endorsed by Cisco.
