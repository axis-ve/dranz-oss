# dranz/ui

React parts for agent apps: a message list, a composer, a model chooser, approvals, diffs, handoffs, settings and the shell around them. Built on shadcn/ui conventions, Tailwind CSS v4 and Radix.

- Every part takes plain props and fetches nothing. Use one, or all of them.
- State works both ways in most of them: pass `value` and `onValueChange` to hold it yourself, or `defaultValue` to leave it to the part. `open` works the same.
- Every part works from the keyboard and fits a 320px screen, in a dark and a light theme.
- Parts take `className` and `ref`. No `ref`: `Markdown`, `ComposerInput`, `ModelPicker`, `ModelPickerHelp`, `EvidenceExport`, `ResizablePanelGroup`, `ResizablePanel`, `ResizableHandle` and the whole screens. `EvidenceExport` takes no `className` either.

## Quick start

You need React 19 and Tailwind CSS v4.

```bash
npm install dranz
```

Or copy single components into your project with the shadcn CLI (after adding `"@dranz": "https://dranz.ai/r/{name}.json"` under `registries` in `components.json`):

```bash
npx shadcn@latest add @dranz/composer
```

In your stylesheet:

```css
@import "tailwindcss";
@import "dranz/ui/theme.css";

body {
  background: var(--background);
  color: var(--foreground);
  font-family: var(--font-sans);
}
```

A whole chat page:

```tsx
import { useState } from "react";
import { Composer, MessageList, type MessageData } from "dranz/ui";

export function Chat({ ask }: { ask: (text: string) => Promise<string> }) {
  const [items, setItems] = useState<MessageData[]>([]);
  const [busy, setBusy] = useState(false);

  async function send(text: string) {
    setItems((all) => [...all, { id: crypto.randomUUID(), role: "user", text }]);
    setBusy(true);
    const answer = await ask(text);
    setItems((all) => [...all, { id: crypto.randomUUID(), role: "assistant", text: answer }]);
    setBusy(false);
  }

  return (
    <main className="flex h-dvh flex-col gap-3 p-4">
      <MessageList className="min-h-0 flex-1" items={items} empty="Ask something." />
      <Composer placeholder="Message" busy={busy} onSubmit={send} />
    </main>
  );
}
```

In Next.js, put `"use client"` on top of a file that holds state, like this one. Parts that only show something also work in a server component.

## Arrange the parts yourself

The large parts are made of smaller ones. Use the short form, or give children and put them where you want.

```tsx
import { Composer, ComposerAttach, ComposerInput, ComposerSend, ComposerToolbar } from "dranz/ui";

export function MyComposer({ onSend, onFiles }: { onSend: (text: string) => void; onFiles: (files: File[]) => void }) {
  return (
    <Composer onSubmit={onSend} onAttachFiles={onFiles}>
      <ComposerInput placeholder="What should change?" />
      <ComposerToolbar start={<ComposerAttach />}>
        <ComposerSend />
      </ComposerToolbar>
    </Composer>
  );
}
```

`useComposer()` gives a control of your own the text, `send`, `busy` and the rest.

A model chooser takes the providers you have. With one provider it shows only that provider's models. Give it the list your provider returns, never one you typed in.

```tsx
import { useState } from "react";
import { ModelPicker, type ModelRoute, type ProviderStatus } from "dranz/ui";

export function Models({ providers }: { providers: ProviderStatus[] }) {
  const [route, setRoute] = useState<ModelRoute | null>(null);
  return <ModelPicker providers={providers} value={route} onValueChange={setRoute} />;
}
```

| Part | Made of |
| --- | --- |
| `Composer` | `ComposerInput`, `ComposerToolbar`, `ComposerQueue`, `ComposerAttachments`, `ComposerChip`, `ComposerAttach`, `ComposerMic`, `ComposerSend`, `ComposerModeSelect` |
| `ModelPicker` | `ModelPickerTrigger`, `ModelPickerList`, `ModelPickerProviders`, `ModelPickerEffort` |
| `AppShell` | `AppShellFrame`, `AppShellHeader`, `AppShellBrand`, `AppShellRail`, `AppShellRailToggle`, `AppShellRailEdge`, `AppShellMain`, `AppShellTabs`, with `useRail` |
| `ResizablePanelGroup` | `ResizablePanel`, `ResizableHandle` |
| `SettingsShell` | `SettingsGroup`, `SettingsRow` |
| `Card` | `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter` |
| `Field` | `FormActions`, `FormError` |
| `Page` | `PageScroll`, `PageColumn` |
| `MessageList` | `Message`, `MessageByline`, `MessageActions`, `MessageAttachments`, `AgentStep`, `AgentStepList`, `Thinking` |
| `Memory` | `MemoryBank`, `MemoryMark`, `MemoryNote`, `MemoryConflict`; `ContextSavingsStrip` goes with it |
| `Swarm` | `ActivityTrace`, `AgentCount`; `DelegationTree` and `MergeStream` read the same snapshot |

The smaller ones that show inside others: `InlineCode` in `Markdown`, `ApprovalDetail` in `AskDock`, `ThreadMark` in `ThreadRail`, `PlanMeters` in `CompanionUsage`.

Put `<FileLinks>` around a conversation, and a file it names, such as `src/app.ts:12`, becomes a button that opens it in your app.

`Composer` reads names in a message: `@codex check the patch` shows who will do it as a chip. With `councils`, two or more names ask all of them, and each name is a chip with the model that answers. `Swarm` shows a council too. Give it `onGoOn`, and one that was stopped can carry on with what is not finished.

`Page` is a page that scrolls, in the same column as the messages of a `MessageList`. Put the composer in a `PageColumn`, and a `StartScreen` in a `PageScroll` while a thread is empty, and every left edge is one line.

`FileBrowser` and `HandoffDialog` read nothing themselves. Each says what was chosen, and you give it what belongs to that:

```tsx
import { useEffect, useState } from "react";
import { FileBrowser, type OpenFile } from "dranz/ui";

export function Files({ paths, read }: { paths: string[]; read: (path: string) => Promise<string> }) {
  const [file, setFile] = useState<OpenFile | null>(null);
  const [text, setText] = useState<string>();
  useEffect(() => {
    setText(undefined);
    let here = true;
    if (file) void read(file.path).then((said) => here && setText(said));
    return () => { here = false; };
  }, [file, read]);
  return <FileBrowser files={paths} value={file} onValueChange={setFile} text={text} />;
}
```

`HandoffDialog` works the same way: `onRouteChange` names the model that was chosen, and `brief` is what you put together for it. `onSubmit` has the model, the next task and the brief with what the person changed.

## All parts

| For | Parts |
| --- | --- |
| Conversation | `MessageList`, `Message`, `MessageAttachments`, `Markdown`, `CodeBlock`, `AgentStep`, `Thinking`, `Composer` |
| Models | `ModelPicker`, `ModelPickerList`, `ModelPickerProviders`, `ModelPickerEffort`, `ProviderIcon` |
| Coding | `FileBrowser`, `DiffView`, `CheckpointBar`, `Terminal`, `ShellWindow`, `CommandLine`, `CopyButton` |
| Asking and passing on | `AskDock`, `MayWindow`, `HandoffDialog`, `HandoffRule`, `AgentStepDelegated`, `Swarm`, `AgentCount`, `DelegationTree`, `MergeStream` |
| Memory | `Memory`, `ContextSavingsStrip` |
| App frame | `AppShell`, `ResizablePanelGroup`, `ThreadInbox`, `useThreadInbox`, `ThreadRail`, `ThreadSwitcher`, `CommandPalette`, `StatusHud`, `Page`, `PageScroll`, `PageColumn`, `PageHeader`, `StartScreen`, `SettingsShell`, `SettingsRow`, `Toaster` |
| Setup | `PresetCard`, `PresetGrid`, `FlightCheck`, `AccountPanel` |
| Forms | `Button`, `Field`, `Input`, `Textarea`, `SelectMenu`, `Picks`, `Switch`, `Dialog`, `ConfirmDialog` |
| Small things | `Badge`, `Card`, `Notice`, `EmptyState`, `Meter`, `Lamp`, `LampStatus`, `Figure`, `FactList`, `Truncate`, `PathText`, `Facts`, `Sign` |
| Company work | `ApprovalChain`, `PolicyTable`, `AuditLog`, `SpendPanel`, `SpendByDay`, `IncidentTimeline`, `DataBoundary`, `AccessMatrix`, `EvidenceExport`, `ConnectionList`, `RunQueue` |
| Companion | `Companion`, `CompanionPager`, `CompanionUsage`, `ReportCardBar`, `ReportCard`, `ReportCardCells`, `ReportCardGrade`, `useCompanionState` |
| Brand | `Mark`, `DranzMark`, `Eyes`, `CompanionPortrait`, `LivingGround`. See the trademark notice below. |

`Terminal` has its own import. It needs xterm.js and one addon, `@xterm/addon-fit`, which fits it to its box. The kit does not install them for you:

```bash
npm install @xterm/xterm @xterm/addon-fit
```

`npx shadcn@latest add @dranz/terminal` installs both.

```tsx
import { Terminal } from "dranz/ui/terminal";

export function Shell({ socket }: { socket: WebSocket }) {
  return (
    <div className="h-80">
      <Terminal
        transport={{
          onOutput: (write) => {
            const listen = (event: MessageEvent<string>) => write(event.data);
            socket.addEventListener("message", listen);
            return () => socket.removeEventListener("message", listen);
          },
          send: (data) => socket.send(data),
        }}
      />
    </div>
  );
}
```

Keep the `transport` object the same between renders in a real app, with `useMemo`: a new one starts a new terminal.

## Theming

The parts take on the look of the page they are on: its shadcn/ui colours, its `--font-sans` and its `--radius`. What the page does not have, they fill in with light colours.

For the look of Dranz itself, put `data-theme="night"` or `data-theme="paper"` on `<html>`. That brings the square corners and Geist, for the whole page. `"dark"` and `"light"`, or the classes `.dark` and `.light`, change only the colours. All four work on any element.

The colours are CSS variables with the names shadcn/ui uses. Set them after the import to use your own. Text has to stay readable on what is behind it: aim for a contrast of 4.5 to 1.

```css
@import "tailwindcss";
@import "dranz/ui/theme.css";

:root,
[data-theme="night"] {
  --primary: #7cc4ff;
  --primary-foreground: #06121c;
  --font-sans: "Inter", sans-serif;
  --font-mono: "JetBrains Mono", monospace;
}

[data-theme="paper"] {
  --primary: #0b4f86;
  --primary-foreground: #ffffff;
}
```

`[data-theme="night"]` is there for the windows that stay dark on a light page.

| Variables | What they colour |
| --- | --- |
| `--background`, `--card`, `--popover`, `--secondary`, `--muted` | Grounds, each with a `-foreground` for its text |
| `--primary`, `--destructive` | The main button, and one that cannot be undone |
| `--border`, `--input`, `--ring` | Lines, the edge of a field, the focus line |
| `--wait`, `--ok`, `--stop` | Live state: waits for you, fine, stopped. The `-ink` ones are for words. |
| `--syn-*` | Coloured code |
| `--glass` | Windows that stay dark: `Terminal` and `ShellWindow` |
| `--hood` | The dark glass of `Companion`, `CompanionPortrait`, `CompanionPager`, the face on a `ReportCard`, and the wall of `Memory` |

`tokens.json` has the same values in the W3C design token format.

### Two looks

Lit is the default: square corners, clear lines, lamps that move in steps. Classic has gentle corners, quieter lines and a warmer ground. Every component wears both, by day and by night. Put `data-look` on `<html>`, or on any element:

```html
<html data-theme="paper" data-look="classic">
```

Classic comes with `theme.css`. If you installed single parts with the shadcn CLI, add it once:

```bash
npx shadcn@latest add @dranz/classic
```

These shape a look. Set them to make your own:

| Variables | What they shape |
| --- | --- |
| `--radius` | Corners. Yours stay as they are. With `data-theme="night"` or `"paper"` they are square. |
| `--round` | Lamps, meters and switches |
| `--inset` | How far a marked row stands in from the edge of its menu |
| `--lift` | The shadow under menus and dialogs |
| `--unroll` | The timing of menus and dialogs as they open |
| `--control-compact`, `--control` | The two control heights: 28px default (buttons, tabs, selectors, toolbars) and 32px (text fields and primary CTAs) |

On a touch screen (`pointer: coarse`), controls grow to 36px and 40px by themselves.

## Windows and Linux

Write a shortcut the Mac way, `⌘⇧M`. The parts that show it read `Ctrl+Shift+M` on other systems. For your own text, use `useShortcutLabel()`. If your app knows the system better than the browser does, put `<ShortcutKeys value="other">` or `value="mac"` around it. The parts only show keys. Your app listens for them, with two exceptions: an `AppShell` folds its rail with `⌘B`, and an `AskDock` answers to `1` (once), `2` (on this branch, when that is offered) and `0` (deny). With several docks on a page only one answers: the one with the focus, else the first. `hotkeys={false}` leaves those keys to you.

## Panes and the side rail

`AppShell` has a rail that folds to its icons: by the button in the bar, by dragging its edge, or with `⌘B`. To keep that between visits, or to fold it from a menu of your own, hold it yourself:

```tsx
import { useState, type ReactNode } from "react";
import { AppShell, useRail } from "dranz/ui";

export function App({ children }: { children: ReactNode }) {
  const [page, setPage] = useState("chat");
  const rail = useRail({ storageKey: "my-app-rail" });
  return (
    <AppShell
      rail={rail}
      items={[{ id: "chat", label: "Chat", sign: "talk" }, { id: "files", label: "Files", sign: "file" }]}
      value={page}
      onValueChange={setPage}
    >
      {children}
    </AppShell>
  );
}
```

`useRail({ hotkey: false })` leaves `⌘B` to you. In text that can be bold, the key stays with the text anyway.

To keep the side rail clear to only what needs you or is in flight, pass `ThreadInbox` with `useThreadInbox` as `railContent`:

```tsx
import { AppShell, ThreadInbox, useThreadInbox, type ThreadListItem } from "dranz/ui";

export function Workspace({ threads, openId, onOpen }: { threads: ThreadListItem[]; openId: string | null; onOpen: (id: string) => void }) {
  const inbox = useThreadInbox({ items: threads, activeId: openId, storageKey: "my-app-inbox" });
  return (
    <AppShell
      items={[{ id: "chat", label: "Chat", sign: "talk" }]}
      value="chat"
      railContent={<ThreadInbox {...inbox.props} value={openId} onValueChange={onOpen} />}
    >
      …
    </AppShell>
  );
}
```

Idle threads start in a collapsed **Settled** shelf (`defaultSettled: true`, or set `false` with `autoSettleAfterMs` to keep recent ones active until settled). Any thread that starts working, asks for approval, fails, finishes unseen or receives newer activity wakes back up automatically. The inbox-and-settled-shelf interaction model is inspired by [T3 Code](https://github.com/pingdotgg/t3code)'s sidebar inbox.

For panes inside a page, put a handle between two panels. People drag it, or move it with the arrow keys. Two clicks set it back.

```tsx
import type { ReactNode } from "react";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "dranz/ui";

export function ChatWithFiles({ chat, files }: { chat: ReactNode; files: ReactNode }) {
  return (
    <ResizablePanelGroup storageKey="my-app-panes">
      <ResizablePanel id="chat" minSize={400}>{chat}</ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="files" defaultSize={480} minSize={320} groupResizeBehavior="preserve-pixel-size">{files}</ResizablePanel>
    </ResizablePanelGroup>
  );
}
```

A number is pixels, `"30%"` is a share. The group fills its parent, so the parent needs a height. A panel with `collapsible` folds to its `collapsedSize`, and `orientation="vertical"` puts the panes one above the other. It stands on `react-resizable-panels`, so everything in its documentation works here too.

In a desktop app with a hidden title bar, `AppShell` can stand in for it. Its header then moves the window and leaves room for the window's own buttons: `macDesktopInset` on macOS, `windowsTitleBar` on the others.

`data-scrollbars="lit"` on `<html>` gives quiet, square scrollbars. Set it on a Mac too: with a mouse, or under the pointer, macOS draws a wide grey track.

## Take single parts with the shadcn CLI

This copies the source into your project, so you can change it. You need Tailwind CSS v4 and a `components.json` with the `@dranz` registry:

```json
{
  "registries": {
    "@dranz": "https://dranz.ai/r/{name}.json"
  }
}
```

Then add any component by name:

```bash
npx shadcn@latest add @dranz/composer @dranz/diff-view
```

Files go to a `dranz` folder inside your `ui` and `lib` aliases, for example `@/components/ui/dranz/button`. Your own `button.tsx` stays as it is.

The first install also changes your stylesheet:

- It adds the kit's color variables to `:root` (light) and `.dark` (dark). A variable you already have in those rules keeps its value, so the components use your colors.
- It maps those variables to Tailwind colors in `@theme inline`. If your project defines the same color names in a plain `@theme` block, these take over.
- The CLI adds `@custom-variant dark (&:is(.dark *))` when you have no custom variant. `dark:` classes then follow the `.dark` class, not the system setting.
- The few rules that are not Tailwind classes go into cascade layers named `dranz-*`. One stands outside them, for the kit's own text fields on an iPhone. Fonts, corner radius and element styles such as `body` are left alone, and so are your own fields.

## Parts for company work

`ApprovalChain`, `PolicyTable`, `AuditLog`, `SpendPanel`, `SpendByDay`, `IncidentTimeline`, `DataBoundary`, `AccessMatrix`, `EvidenceExport`, `ConnectionList` and `RunQueue`. Each takes plain props, fetches nothing and works alone. `Card` is the frame they share: use `flush` inside a screen that already draws its own lines.

They show what you give them. The checks behind them are in the other packages:

- `evaluateApprovalChain()` in `dranz/types` works out an approval's steps.
- `listPolicyRules()` and `testPolicy()` in `dranz/handoff` give `PolicyTable` its rules and answers.
- `AuditChain` in `dranz/handoff` keeps the hash chain. Its README says what that proves.
- `querySpend()` in `dranz/handoff` gives spend by provider, model, project or thread.

## The companion and the report card

`Companion` is a companion in one piece of dark glass. Open, it is a portrait with one or two readings. Folded, a pager stays, with his eyes beside the words.

```tsx
import { useState } from "react";
import { Companion, useCompanionState, type CloakyState } from "dranz/ui";

export function Rail({ now, title }: { now: CloakyState; title: string }) {
  const [open, setOpen] = useState(true);
  return (
    <Companion
      label="Cloaky"
      state={useCompanionState(now)}
      title={title}
      provider="claude"
      readings={[{ label: "Venice spent", short: "Cost", value: "$0.42" }]}
      open={open}
      onOpenChange={setOpen}
    />
  );
}
```

- `state` picks the eyes. Give it only what is really happening. `useCompanionState` keeps "done" for six seconds and takes a short pause in the text for writing.
- `note` is one more line for the pager, such as what is waiting, or "Earned an A" after a first grade.
- `provider` colours the folds of the hood and shows the agent's mark and name. While a helper works, pass the helper's. The colour steps back while the state has a light of its own, such as a question or a failure. Models on this computer have no colour.
- In an `AppShell`, pass it as `railFooter`.

`ReportCardBar` shows the agents a person works with most as ten lamps. Press it for the report card. It hides in windows under 820px, so put `ReportCard` on a page as well.

```tsx
import { ReportCardBar, ReportCard, type ReportCardData } from "dranz/ui";

export function Reports({ report, onOpenLedger }: { report: ReportCardData; onOpenLedger: () => void }) {
  return (
    <>
      <ReportCardBar report={report} onShowAll={onOpenLedger} showAllLabel="Open Ledger" />
      <ReportCard report={report} detailed />
    </>
  );
}
```

The kit draws a `ReportCard`, it does not grade. Give a model no `grade` before it has enough runs, and set `best` only when its lead is more than chance. Otherwise set `tied`.

`glassHues(provider)` has the colours for lamps on dark glass, and `providerHues(provider)` those for drawings on the page. Show the provider's mark or name with either.

## Whole screens to start from

Three blocks put the parts together. Each comes with a sample file, so it draws at once. Replace the sample with your data.

```bash
npx shadcn@latest add @dranz/incident-room
npx shadcn@latest add @dranz/compliance-review
npx shadcn@latest add @dranz/spend-and-usage
```

```tsx
import { IncidentRoom } from "@/components/dranz/incident-room";
import { incidentRoomSample } from "@/components/dranz/incident-room-sample";

export default () => <IncidentRoom {...incidentRoomSample} />;
```

From the npm package they are in `dranz/ui/blocks`.

## What an import costs

Only what you use is bundled. Minified and gzipped, without React:

| Import | Size |
| --- | --- |
| `Button` | 16 KB |
| `Composer` | 53 KB |
| `ModelPicker` | 88 KB |
| `MessageList`, with Markdown and coloured code | 155 KB |
| Everything | 314 KB |

The first one you use brings `tailwind-merge` and the icons. The next ones share them.

## Names of props

What is chosen is `value` with `onValueChange`, and what is open is `open` with `onOpenChange`, in nearly every part. A few that hold more than one choice name each: `openId` in `AuditLog`, `groupId` and `selectedRowId` in `SpendPanel`, `selectedId` in `MemoryBank`.

## Working on the kit

`pnpm gallery` opens every part with its states. `/?view=parts&part=Dialog&theme=paper` shows one, `/?view=screen&part=IncidentRoom` a whole screen. The accessibility test goes through the list in `gallery/catalog.tsx`.

`pnpm check:parts` names every part that lacks one of its five things: an export, a registry item, an entry of its own in the gallery, a test, and a line in this file. `pnpm check` runs it too.

### The registry

`pnpm registry` builds `registry/` from the imports and styles in `src/` with `@dranz/` namespace dependencies. A file in `src/blocks` becomes a block, with its `-sample.ts` beside it. To generate URL-addressed dependencies for another host, pass `--base-url https://example.com/r --out folder`.

`pnpm test:registry` installs the items with the real CLI into clean projects, then runs `tsc` and `vite build`. It needs the network. Add `--every` to also install each item alone.

## Trademark Notice

The source code in `dranz/ui` is licensed under the MIT License. **Dranz**, the **Dranz** twin-chevron mark (`DranzMark`), and **Cloaky** (including the owl/hood mark `Mark` / `CompanionPortrait` / `Companion`) are trademarks of **Neo Intelligence Tech, Inc.** and are not granted under the MIT License for confusingly similar competing branding. Icon marks in `ProviderIcon` follow their upstream licenses (Simple Icons CC0-1.0, LobeHub static SVG icons MIT).

## License

MIT — Copyright (c) 2026 Neo Intelligence Tech, Inc.
