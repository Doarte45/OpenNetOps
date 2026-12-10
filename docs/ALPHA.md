# OpenNetOps alpha

Thanks for trying an early build. Expect rough edges, and please report
anything odd.

## Install

### Windows (x64)

Download one of the two Windows builds:

- **`OpenNetOps-Setup-<version>.exe`**: an installer. It installs for your user
  only, needs no admin rights, and adds a Start menu entry.
- **`OpenNetOps-<version>-portable.exe`**: a single exe that runs without
  installing. It starts a little slower.

The builds aren't code-signed yet, so Windows SmartScreen will say "Windows
protected your PC". Click **More info → Run anyway**. Some antivirus tools also
flag the bundled backend (`opennetops-backend.exe`) as an unknown program; it's
the local helper that talks to your devices.

### Linux (x64)

- **`OpenNetOps-<version>-x86_64.AppImage`**: runs on most distributions
  without installing. Make it executable (`chmod +x OpenNetOps-*.AppImage`)
  and run it. Some distributions need `libfuse2` for AppImages.
- **`OpenNetOps-<version>-amd64.deb`**: for Debian, Ubuntu and derivatives
  (`sudo apt install ./OpenNetOps-*.deb`). Adds an OpenNetOps menu entry.

## First run

1. **Pick an agent.** Open **Settings** (the gear in the title bar, or
   **Ctrl+,**) and go to **Agents**. Either paste an OpenRouter API key
   (`sk-or-v1-…`) for the built-in agent (you pay OpenRouter directly, and
   the key is stored encrypted on your machine), or use your own Claude Code,
   Codex or Antigravity install, signed in as you. OpenNetOps doesn't include
   or sell model access: those agents run on your own plan, with its limits
   and billing. Settings opens by itself on first run if no agent is ready.
2. **Try the example.** Go to **File → Open example topology**. When asked to
   unlock credentials, skip it: the example is a small simulated network
   (three VyOS routers and four PCs), so nothing touches a real network.
   Try asking:
   - "What devices do I have?"
   - "Compare the routing tables on HQ, Branch1 and Branch2"
   - "Can PC1 reach PC4? If not, find out why and fix it" (it can't; the fix
     shows the approval step)
3. **Real devices (optional).** Use **File → Open from GNS3 server…** to open
   a GNS3 project, or set each Node's vendor and management IP in the
   inspector. Create the encrypted credential file and add credentials in
   **Settings → Vault**, then pick a credential for each Device.

## Please know

- The agent can run commands on **real devices over SSH**. It needs your
  approval before any config change, but read each approval before you accept
  it, and use lab gear while testing.
- Windows and Linux (x64) only for now; no macOS build yet.
- The app checks GitHub for updates and offers them; nothing downloads until
  you click **Update**. Your chats, settings and API key are kept. You can
  turn the check off in Help.

## Reporting problems

Press **?** for help, note the version shown at the bottom, and click **Open
logs folder**. Please attach `main.log` (and `main.old.log` if present) to
your report, along with what you did and what you expected.
