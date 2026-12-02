# Device I/O lives in a local Python sidecar, not in Electron

Everything that touches a **Device** or a secret runs in a FastAPI process that Electron main starts on `127.0.0.1`: the **Operation** executor (netmiko over SSH, or the GNS3 telnet console), the **Vault**, the **Simulator**, the GNS3 server client and the LLM proxy (see `0004-llm-proxy.md`). The renderer draws the **Topology** and runs the agent loop; when the agent or the user needs a **Device**, the request goes to the sidecar over HTTP. We chose Python for one reason: netmiko already knows how to talk to dozens of network OSes (prompts, paging, enable and config modes, commit), and that knowledge is most of the work.

## Considered options

- **Everything in Node** (`ssh2` plus our own per-**Vendor** drivers): one language and one process, but we would be rewriting netmiko's vendor handling one OS at a time.
- **A compiled helper in Go or Rust**: small and fast to start, but it has no netmiko either, and it would add a third language.
- **Doing device I/O in Electron main** with a Python child per **Operation**: no long-lived process, but every Operation pays Python's start-up cost and nothing can keep the **Vault** unlocked between them.

## Consequences

- Two toolchains: Node for the app, Python (via `uv`, locked in `backend/uv.lock`) for the sidecar. `scripts/check.sh` checks both.
- Release builds freeze the sidecar with PyInstaller (`backend/packaging/`), so users don't need Python; dev runs it from `backend/.venv`.
- The sidecar picks a free port and announces it on its first stdout line together with two random bearer tokens. The session token goes to the renderer; the control token stays in main, so only main decides which file the **Vault** is opened from. Every endpoint except `/healthz` needs a token, so another local process or a web page can't drive it.
- Main owns the sidecar's lifecycle: it respawns a crashed sidecar with backoff and logs its output to `main.log`.
- The sidecar keeps its state in memory (the pushed **Topology**, the unlocked **Vault**, the API key). After a restart main pushes the key again and the renderer the Topology, while the **Vault** is locked until the user unlocks it again.
