# A Terminal session is the user's own line to a Device, outside Approval

OpenNetOps lets the user open a live command line on a Device in a dock under the canvas, the way an IDE opens a shell. Everything else that reaches a Device is an **Operation**, and every `config` **Batch** in an Operation needs **Approval**. A **Terminal session** does not: the user is typing at the keyboard, so each line they send is already their decision, and asking them to approve their own keystrokes would only make the terminal useless. What a Terminal session gives up in Approval it keeps in audit: when it closes, its transcript is recorded in the operation history with the Source `terminal`.

## Considered options

- **A command bar that turns each line into a one-command Batch** through the Operation runner, so `config` lines still need Approval. It keeps one rule for every change, but it is not a terminal: no `?` help, no tab completion, no interactive prompts, no login or boot screens on a console.
- **No terminal**: the user opens the Device in their own SSH client or the GNS3 console. Cheapest, but the app then can't follow what was done, and Simulated devices have no command line at all.

## Consequences

- The agent cannot see a Terminal session, and nothing typed in one reaches the model. The audit transcript is the Device's output only, never the keystrokes, so a password typed at a prompt the Device doesn't echo is not recorded.
- A Terminal session reaches the same three kinds of Device as an Operation: SSH, a GNS3 console, and a Simulated device. On a Simulated device the Simulator answers each line through the same front end that answers Batches, so `configure` / `set` / `commit` behave as they do for the agent; a commit writes the new configuration onto the Node like an agent commit does (unsaved changes, not an undo step).
- A live session is a WebSocket from the app to the sidecar, which bridges it to an SSH shell or the raw telnet stream of a GNS3 console; nothing logs in for the user on a console (a "Send credential" button can type the Vault's login). The token travels in the first message, not the URL. An SSH Device with no credential still opens: the user types a login, and may save it to the Vault, assigned to the Device, once it works.
- The Simulator stays stateless: the session's mode and uncommitted changes travel with each line, so a respawned sidecar loses nothing.
- Every simulated Vendor has help, listing only what the Simulator answers. It is asked for the way the real device asks for it: VPCS takes `?` / `help` as lines; on VyOS the `?` key sends the unfinished line to the Simulator, which answers what may follow and leaves the session as it was.
- Sessions belong to the open Topology. Switching Topology or closing the window ends them.
- A GNS3 console is one shared line. While an Operation runs on a console the user also has open, the terminal stops taking input and shows why, rather than blocking the Operation.
