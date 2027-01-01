---
name: build-with-dranz
description: Builds AI agent apps with the dranz kit, or adds its parts to a React site that exists - chat, coding agent, approvals, diffs, model picker, threads. Use when someone asks for an AI chat, assistant, agent or copilot in a React app, or names dranz. Not for apps without React.
---

# Build with dranz

Look, understand, make the smallest change that does the job, check once, stop.

First read the short note for yourself, only that one:
[Claude Code](references/claude-code.md) · [Codex](references/codex.md) · [Antigravity](references/antigravity.md)

## Which job is it?

**A new app.** In the folder it belongs in:

```bash
npm create dranz@latest . -- --template chat --provider openai-compatible --yes
npm install
```

Then read `node_modules/dranz/AGENTS.md` once, from top to bottom. It has a complete app in it. Write `server.ts`, `src/App.tsx` and `check.ts`, each in one go, and run `npm run check`.

**A site that exists.** Do not install yet:

1. Study it blind. Every page, like a visitor, 1440 and 390 wide. Assume nothing. Keep pictures.
2. Map it: pages, colours, font, corners, the parts it has.
3. List what is wrong for a visitor, and where.
4. Match the parts. What works stays. The kit is for what is missing.
5. Show the person 3 and 4 in ten lines or fewer. Wait for a yes.
6. Fix the mistakes with the site's own parts.
7. Now add the kit: `npm install dranz`, and `@import "dranz/ui/theme.css";` after `@import "tailwindcss";`.
8. Compare with the pictures. Only what was agreed on may differ.

In full: https://dranz.ai/agents/existing.md

## Find the part before you write one

All from `dranz/ui`. The whole list, by everyday names: https://dranz.ai/llms.txt

| You would call it | It is |
| --- | --- |
| chat input | `Composer` |
| chat history, one message | `MessageList`, `Message` |
| a tool call | `AgentStep` |
| "may I?" before the agent acts | `AskDock` |
| tabs, segmented control | `Picks` |
| dropdown, select | `SelectMenu` |
| modal, "are you sure?" | `Dialog`, `ConfirmDialog` |
| toast | `Toaster`, `toast("Saved")` |
| alert, empty list | `Notice`, `EmptyState` |
| form field | `Field` around `Input`, `Textarea` or `SelectMenu` |
| progress bar | `Meter` |
| icon, provider logo | `Sign`, `ProviderIcon` |
| code, a diff | `CodeBlock`, `DiffView` |
| model selector, chat list | `ModelPicker`, `ThreadSwitcher` |

## Never

- Read `dist`. For the props of one part open `node_modules/dranz/dist/ui/components/<Name>.d.ts`.
- Write your own server, stream, thread store or question before a tool. They are done.
- Put `data-theme="night"` or `"paper"` on a site that exists. It gives the whole site our look.
- Restyle a part. It takes on the colours, font and corners of the page.
- Type a model name. Lists come from the provider.

## Done when

- New app: every step of `npm run check` says `ok`. One pass is enough.
- Existing site: the type check passes, and step 8 shows only what was agreed on.

Then stop. Say in three lines what you did and what you did not check.
