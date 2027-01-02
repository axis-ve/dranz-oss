# Rules for changes

For people and coding agents who work on this repository. To use the packages, start with the [README](README.md).

## What this is

Small parts for coding agents that work alone and fit together: `protocol`, `handoff`, `providers`, `mcp`, `agent`, `ui`, and the starter command `create-dranz`. People get them as one npm package, `dranz`, and as single components from the `@dranz/` shadcn registry. A change is good when someone could take just that part into their own app.

## Code

- **Use the library that exists.** `ai` with `@ai-sdk/openai-compatible` for OpenAI-compatible servers, `tree-sitter-bash` for commands, `@modelcontextprotocol/client` and `/server`, `@agentclientprotocol/sdk`, `zod`, Radix UI, `react-markdown`, `lowlight`, `parse-diff`, `diff`, `react-virtuoso`, `react-resizable-panels`. Write your own only when none fits, and say why in the code.
- **Native addons.** SQLite is Node's own `node:sqlite` (never `better-sqlite3`). No package here brings a native addon.
- **No model names.** Model lists come from the provider at run time. Do not type a versioned model name into source, a default, a starter prompt or an example. When a list cannot be read, say so.
- **Keep what the parts need small.** A package never imports one above it: `protocol`, then `handoff`, then `providers`, then `mcp`, then `agent`. `ui` needs only `protocol`.

## Safety that never gets weaker

- A pinned model is never swapped for another.
- A thread that is set to stay on this computer never reaches a provider elsewhere.
- Commands run in a sandbox that can't read saved keys, can't write outside the project, and has no internet until a person allows it.
- In Auto, what needs to leave the sandbox asks, and so does deleting work, pushing and publishing. Where there is no sandbox, commands ask. Full access asks only before the whole project, the home folder or a disk would be gone.
- A repository's `.dranzpolicy.json` can tighten rules. It cannot switch these off, and what it allows counts only after a person approved that exact file.

## Screens

- **shadcn/ui, Tailwind CSS v4, Radix and `cva`,** with the colour names shadcn/ui uses. No spacing or type variables of your own.
- **One scale.** Text is 12, 14 or 20px, three sizes at most on a screen. Spacing uses the steps 0.5, 1, 2, 3, 4, 6, 8 and 12. Keep an exception only with a `scale-ok:` reason on its line.
- **Mono is for code, commands and diffs.** Model names, branches, paths and labels use the interface font.
- **One line for rows, labels and buttons.** Use `Truncate`, or `PathText` for paths. Paragraphs and opened details wrap, never inside a word.
- **A box has the same space on all sides: 12px.** `p-3`, or `px-3 py-3`. Rows with a fixed height take `px-3` too, so everything starts on one edge. Only a page has wider margins.
- **Two control heights, never a third.** `--control-compact` (28px) default for buttons, tabs, selectors and toolbars; `--control` (32px) for text fields and each screen's primary CTA. Larger touch targets (36px–40px) apply on phone/coarse-pointer viewports only. A ghost button at the edge of a row takes `flush`, so its words or icon end where the row's text ends. No native `<select>`, and no coloured stripe on the left of a selected row. Controls side by side always have the same height: the main button stands out by its fill, never by its size.
- **Every part takes plain props** and fetches nothing. What connects it to an agent lives in `@dranz-oss/agent`.

## Claims

Say what was measured, on what, and where it does worse. Checks that never reach a model are labelled apart from runs with a real one.

## Before you call it done

1. `pnpm check`. It builds, then runs types, tests, model names, format, scale and parts: every part needs an export, a registry item, a gallery entry, a test and a README line.
2. For a stylesheet: `pnpm --filter @dranz-oss/ui guest`, the kit in a site that is not ours. The site has to stay as it was.
3. For a component: look at it in both themes at 1440×900 and 390×844, and use it with the keyboard.
4. For the registry: `pnpm --filter @dranz-oss/ui test:registry`. It needs the network.
5. `gitleaks detect --no-banner` finds nothing.

## Components and tests

- **A new component does a job no other one does.** Otherwise it is an option or a part of an existing one: `ModelPicker` and `ModelPickerList`, in `ModelPicker.tsx` and `ModelPicker.list.tsx`. A part installs with its component and has no page of its own.
- **Keep a test only if it catches a realistic, serious break.** Add to an existing test before you write a new file. Looks get a screenshot, not a test. Do not test wording, that something exists, or that a callback was passed along.
- **A test that cannot run says so.** Skip it with the reason. Never return early and pass.
