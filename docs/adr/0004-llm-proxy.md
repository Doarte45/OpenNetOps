# All LLM traffic goes through the sidecar, which alone holds the API key

The agent loop runs in the renderer (Pi agent), but its model calls don't go to OpenRouter directly. The renderer points pi-ai at the sidecar's OpenAI-compatible `POST /v1/chat/completions`, authenticating with the sidecar's session token, and the sidecar forwards the request with the OpenRouter key added server-side, streaming the reply back. The key is stored by Electron main, encrypted with the OS keyring (`safeStorage`), and pushed to the sidecar at start-up; the renderer never sees it.

## Considered options

- **The renderer calls OpenRouter with the key** (how it first worked): simplest, but the renderer has the largest attack surface in the app (it renders model output, Markdown and device output), so any renderer compromise or leaky dependency would expose a key that bills the user.
- **Proxy through Electron main** over IPC: also keeps the key out of the renderer, but means reimplementing streaming over IPC and putting HTTP client code in main, which we keep small.
- **A `.env` file** for the key: easy for developers, but it leaves the key in plain text in the working copy, and testers of packaged builds don't have one.

## Consequences

- A compromised renderer can still spend the user's credit through the proxy while the app runs, but it can't take the key away with it.
- The proxy forwards only to OpenRouter's chat completions URL; it isn't a general-purpose relay.
- Upstream failures come back as a `502` with a readable message, not a raw traceback.
- Other model providers plug in at the sidecar (or as a separate agent harness), not in the renderer.
