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

1. **Add an OpenRouter API key.** Click the model chip in the chat panel, then
   paste your key (`sk-or-v1-…`). You pay OpenRouter directly for usage. The
   key is stored encrypted on your machine.
2. **Try the example.** Go to **File → Open example topology**. When asked to
   unlock credentials, skip it: the example is a small simulated network
   (three VyOS routers and four PCs), so nothing touches a real network.
   Try asking:
   - "What devices do I have?"
   - "Compare the routing tables on HQ, Branch1 and Branch2"
   - "Can PC1 reach PC4? If not, find out why and fix it" (it can't; the fix
     shows the approval step)
3. **Real devices (optional).** Use **File → Manage credentials…** to create an
   encrypted credential file, then set each node's vendor, management IP and
   credential in the inspector.

## Please know

- The agent can run commands on **real devices over SSH**. It needs your
  approval before any config change, but read each approval before you accept
  it, and use lab gear while testing.
- Windows and Linux (x64) only for now; no macOS build yet.
- No auto-update: install new builds over the old one. Your chats, settings
  and API key are kept.

## Reporting problems

Press **?** for help, note the version shown at the bottom, and click **Open
logs folder**. Please attach `main.log` (and `main.old.log` if present) to
your report, along with what you did and what you expected.
