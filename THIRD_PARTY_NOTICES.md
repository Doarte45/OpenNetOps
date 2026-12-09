# Third-party notices

OpenNetOps is MIT-licensed (see [LICENSE](LICENSE)). The packaged app also
bundles the third-party software listed below. Each entry is covered by its
own terms, not by OpenNetOps' MIT license.

<!-- Add one section per bundled dependency: name, copyright, terms. -->

## Claude Agent SDK

- **Package:** [`@anthropic-ai/claude-agent-sdk`](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), bundled into the app's main process to run Claude Code threads.
- **Copyright:** © Anthropic PBC. All rights reserved.
- **Terms:** used under Anthropic's terms: the [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) page and the [Commercial Terms of Service](https://www.anthropic.com/legal/commercial-terms).
- **Not MIT:** the SDK is not covered by OpenNetOps' MIT license.
- **Claude Code itself is not included.** OpenNetOps doesn't ship Claude Code; Claude Code threads run your own install, under your own sign-in.

Claude Code is a product of Anthropic. OpenNetOps is not affiliated with or endorsed by Anthropic.

## Zod

- **Package:** [`zod`](https://www.npmjs.com/package/zod), bundled into the app's main process for the Agent SDK's tool schemas.
- **Copyright:** Copyright (c) 2025 Colin McDonnell
- **Terms:** MIT License, reproduced below.

```text
MIT License

Copyright (c) 2025 Colin McDonnell

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
