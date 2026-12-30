# Changelog

Notable changes for people using OpenNetOps. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0, so minor versions may
break things).

Add your change under **Unreleased** in the same pull request. To release,
see [RELEASING.md](RELEASING.md): the release notes are that version's
section followed by `docs/ALPHA.md`.

## [Unreleased]

### Added

- Laptop, IP phone, printer and IoT device in the Endpoints palette. A
  laptop works like a Computer (a simulated VPCS by default). Phones,
  printers and IoT devices are drawn as unmanaged End hosts, so they don't
  ask for an OS. Pick one if you can manage the device. GNS3 projects with
  laptop, phone or printer symbols now import as those Kinds.
- Simulated Cisco IOS routers. Pick Cisco IOS as a router's OS and keep it
  simulated to get a Cisco 7200 that speaks real IOS: user and privileged
  EXEC, `configure terminal`, `?` help, abbreviations and IOS's own error
  messages. It models interfaces (addresses, secondaries, shutdown,
  description, IP MTU), loopbacks, static routes (to a next hop, an
  interface or Null0, with a distance), ping and traceroute (traced on the
  canvas), CDP neighbours, and the usual `show` commands, matching the lab's
  real 7200 output. Links to it take its six ports in order. Simulated Cisco
  and VyOS routers can share a Topology.
- OSPF on simulated Cisco IOS routers: `router ospf` with network statements
  or `ip ospf ... area`, router ID, reference bandwidth, passive interfaces,
  stub, totally stubby and NSSA areas, area ranges, redistribution of
  connected and static routes, `default-information originate`, and the
  interface cost, priority, timers, network type and `mtu-ignore`. `show ip
  ospf` (with `interface`, `interface brief`, `neighbor` and `neighbor
  detail`), `show ip protocols` and OSPF routes in `show ip route` print what
  the lab's 7200 prints. Simulated IOS and VyOS routers become OSPF
  neighbours with each other.
- State checks on Cisco IOS routers, real or simulated. They read
  interfaces (state, addresses, IP MTU, description), the OSPF process,
  areas, interfaces and neighbours, and run the same link checks as on VyOS,
  across mixed Cisco and VyOS links too. Ports drawn with short names
  (`Fa0/0`) match the long ones IOS reports.

### Changed

- The simulated Cisco router's `show version` no longer prints Cisco's
  notices or a real serial number, and its `?` help describes each command
  in OpenNetOps' own words. Commands, abbreviations and output formats are
  unchanged.
- NAT is no longer in the Devices panel. It was GNS3's internet uplink, not
  a NAT appliance you could configure; give a lab internet access through a
  Cloud node instead. NAT nodes in saved files and imported GNS3 projects
  still load as before.

### Fixed

- Two devices can no longer end up with names that differ only in case (`R1`
  and `r1`), which made commands to them ambiguous. Pasting now picks a free
  name, and the agent is told to choose another. The agent also can't add
  two devices with the same name at once, blank out a name, or link a device
  to a drawing.
- Check state's summary is written again when the chat runs on Claude Code,
  Codex or Antigravity. It used to fail with "Couldn't write a summary"
  unless the chat used an OpenRouter model.
- In the light theme, the Claude Code, Codex and Antigravity tags and agent
  chip are easier to read: their text was a pale tint meant for the dark
  theme.
- The GNS3 bar's Start all and Stop all buttons no longer break onto two
  lines when the canvas is narrow.
- The inspector's status (such as "Missing credential") stays on one line
  in a narrow inspector, instead of wrapping word by word.
- Opening a file that is damaged or isn't a Topology no longer puts it at
  risk. Before, the next Save wrote the Topology still on the canvas (or an
  empty one) over that file. Now the open Topology, its file and its Threads
  stay as they were. A failed Save As no longer changes the file either.
- Operations run in an unsaved Topology stay with it. They used to appear in
  the next unsaved Topology's history too, and were saved with whichever
  Topology was saved next.
- Undo and redo no longer bring back a Simulated device's old configuration.
  Undoing any edit made before a commit, even moving another device, used to
  revert the committed configuration without a word.
- Stop now works right after you send a message on Claude Code, Codex or
  Antigravity. While the CLI was still starting, or finishing a turn you had
  just stopped, Stop was ignored and the message was sent anyway. The same
  goes for `/compact`. The message stays in the Thread, and the agent sees it
  with your next one.
- A Claude Code Thread whose saved Claude Code conversation is gone (cleaned
  up by Claude Code, for instance) no longer forgets what was said before.
  The Thread is replayed to Claude with your next message.
- Stopping `/compact` on Claude Code, Codex or Antigravity no longer says the
  context was compacted.

## [0.2.0-alpha.2] - 2026-12-10

### Added

- A Settings dialog (gear in the title bar, or Ctrl+,). Its Agents section
  sets the harness new Threads start on and shows each harness's state: where
  its CLI was found and which version, against the tested one; a login test
  (Claude Code and Codex) or sign-in (Antigravity); and the last error a run
  hit in this session. The OpenRouter API key and models moved here from the
  Models dialog. When no harness can run, Settings opens by itself once, and
  the gear keeps a dot until one can.
- Settings sections for GNS3 (the saved server, user and remembered
  password: connect to save, or forget them), the Vault (its file, and
  unlocking or managing credentials), Appearance (theme and interface labels)
  and About (version, data and logs folders, license). The banner a Thread
  shows for a missing or outdated CLI links to its card in Settings.
- Start or stop a whole GNS3 project at once: Start all and Stop all in the
  GNS3 bar above the canvas and in the command palette. Nodes start two at a
  time so the lab host isn't overloaded.
- Right-click a selection to start, stop or reload just those GNS3 Nodes.
  Stopping or reloading more than one asks first.
- A GNS3 Node that fails to start, stop or reload is now named in the GNS3
  bar, with the server's reason.
- App updates. The app checks GitHub for a newer release at startup and
  every 6 hours and offers it; **Update** downloads it and restarts into the
  new version. If an Operation or agent turn is running when the download
  finishes, **Restart to update** stays disabled until it's done, and then
  you click it. Works for the Windows installer, the portable `.exe`, the
  AppImage and the `.deb` (which asks for your password). Alpha and beta
  builds are offered pre-releases; stable builds only stable releases. Turn
  the automatic check off, or check now, in Help;
  `OPENNETOPS_DISABLE_UPDATES=1` turns updates off entirely. 0.2.0-alpha.1
  has no updater, so install this release by hand; later ones arrive by
  themselves.

### Fixed

- Title bar items no longer overlap at narrow widths: the search box
  narrows, then drops its shortcut hint, then becomes an icon, and the
  Vault chip shows only its lock icon in very narrow windows.
- The canvas right-click menu now opens on a group selected by dragging a box
  around it.

### Changed

- The window has a minimum size of 800×560.
- The harness, model and reasoning chips under the composer are now one chip
  (`Model · Level`, tinted like the Thread's harness tag). It opens one
  picker: a Favorites tab with every harness's starred models, a tab per
  harness to browse and star its models, and the selected model's reasoning
  levels. Picking a model on another harness's tab switches an empty Thread
  to that harness.

## [0.2.0-alpha.1] - 2026-12-09

First public alpha.

### Added

- Choose the agent harness per Thread: the built-in agent, or your own
  Claude Code, Codex or Antigravity install with its own sign-in. The agent
  still only gets OpenNetOps' tools, and every `config` Batch still needs
  your Approval. Claude Code on a Claude plan shows no spend.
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
