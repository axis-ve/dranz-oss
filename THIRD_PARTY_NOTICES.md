# Third-Party Notices

This project includes or depends on the following open-source software and assets. Each component remains subject to its respective upstream license.

| Component | License | Notes |
| --- | --- | --- |
| `zod` | MIT | Schema validation & JSON Schema export |
| `tree-sitter-bash` `0.25.1` (grammar inside `@dranz-oss/handoff`) | MIT | Copyright (c) 2017 Max Brunsfeld — Reads shell commands |
| `web-tree-sitter` `0.27.3` (runtime inside `@dranz-oss/handoff`) | MIT | Copyright (c) 2018 Max Brunsfeld — WASM runtime for tree-sitter grammars |
| `@agentclientprotocol/sdk` | Apache-2.0 | Official ACP v1 client SDK |
| `ai`, `@ai-sdk/openai-compatible` | Apache-2.0 | Vercel AI SDK — Streaming text & tool loop for Ollama, LM Studio, Venice, and OpenAI-compatible servers |
| `@anthropic-ai/claude-agent-sdk` `0.3.358` | Commercial Terms (Anthropic PBC) | Official Claude Agent SDK (`SEE LICENSE IN README.md`) |
| `@modelcontextprotocol/client`, `@modelcontextprotocol/server`, `@modelcontextprotocol/node` | Apache-2.0 / MIT | Official Model Context Protocol SDK |
| `@secretlint/core` `15.5.0` | MIT | Copyright (c) 2020 azu — Secret detection engine and built-in rules for DLP |
| `@radix-ui/react-*` | MIT | Accessible headless UI primitives |
| `eventsource` | MIT | Event stream that can send a header |
| `cmdk` | MIT | Command palette component |
| `highlight.js`, `lowlight` | BSD-3-Clause / MIT | Syntax highlighting in code blocks and diffs |
| `react-markdown`, `remark-gfm`, `remark-breaks` | MIT | Markdown |
| `hast-util-to-jsx-runtime` | MIT | Highlighted code as React elements |
| `parse-diff` | MIT | Reads unified diffs |
| `diff` | BSD-3-Clause | Compares two texts line by line |
| `react-resizable-panels` | MIT | Panes that people can resize |
| `react-virtuoso` | MIT | Long message lists |
| `copy-to-clipboard` | MIT | Copy buttons, also on plain http |
| `@tanstack/react-table`, `@tanstack/react-virtual` | MIT | Tables, and drawing only the rows on screen |
| `class-variance-authority`, `clsx`, `tailwind-merge` | Apache-2.0 / MIT | Class names |
| `@xterm/xterm`, `@xterm/addon-fit` (optional) | MIT | The terminal view |
| `sonner` | MIT | Toast notifications |
| `react` / `react-dom` | MIT | UI runtime |
| Simple Icons SVG paths (`@dranz-oss/ui` `ProviderIcon`) | CC0-1.0 | Official monochrome brand icon paths |
| `@lobehub/icons-static-svg` paths (`@dranz-oss/ui` `ProviderIcon`) | MIT | Official monochrome AI model icon paths |
| `typescript`, `vitest`, `happy-dom`, `jsdom`, `@testing-library/*`, `axe-core`, `vite` (dev only) | Apache-2.0 / MIT / MPL-2.0 | Build & test tooling |

## MIT License Notices for Embedded & Security Dependencies

The following MIT-licensed components are embedded in or depended on directly by `@dranz-oss/handoff`:

- **`web-tree-sitter` 0.27.3** — Copyright (c) 2018 Max Brunsfeld
- **`tree-sitter-bash` 0.25.1** — Copyright (c) 2017 Max Brunsfeld
- **`@secretlint/core` 15.5.0** — Copyright (c) 2020 azu

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Apache-2.0 and BSD-3-Clause Dependencies

Dependencies licensed under the Apache License, Version 2.0 (including `@agentclientprotocol/sdk`, `@modelcontextprotocol/client`, `@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `ai`, `@ai-sdk/openai-compatible`, and `class-variance-authority`) are provided under the terms of the Apache License 2.0 (<https://www.apache.org/licenses/LICENSE-2.0>). Dependencies licensed under the BSD 3-Clause License (including `highlight.js` and `diff`) retain their upstream copyright notices and disclaimers in their respective package distributions.

## Third-Party Trademarks

Names, logos, and monochrome brand marks displayed by `@dranz-oss/ui` (`ProviderIcon`, including Anthropic/Claude, OpenAI/Codex, Google/Gemini/Antigravity, xAI/Grok, Venice, Meta, Mistral, DeepSeek, Qwen, Ollama, and LM Studio) are the property of their respective trademark owners. They are used solely for nominative compatibility identification; no affiliation, sponsorship, or endorsement is implied.

## Acknowledgments

- **[T3 Code](https://github.com/pingdotgg/t3code)** (Ping Labs) — The inbox-first thread sidebar model (`ThreadInbox` and `useThreadInbox`, with active attention triage, settle/reopen actions, pinning, unread flags, and a collapsed Settled shelf) was inspired by T3 Code's Sidebar V2 inbox design. Dranz's implementation is written from scratch on Radix UI and Tailwind CSS v4.
  The idea for the council review (`runCouncil`), where several agents answer the same question and their answers are compared, came from Theo and T3 Code too. The code is our own.
