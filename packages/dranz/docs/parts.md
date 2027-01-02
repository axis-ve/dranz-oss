# The page: parts, look, phone

All parts come from `dranz/ui`. They take `className` and the usual attributes of their element.

| Part | Props worth knowing |
| --- | --- |
| `Button` | `variant` (`default`, `outline`, `ghost`, `destructive`), `size="lg"` beside an `Input`, `sign` (`plus`, `download`, `close`, `search`, `folder`, `settings`, `talk`, `undo`), `iconOnly` with an `aria-label`, `asChild` for a link |
| `Card` | `title`, `note`, `actions`. Put the text in a `CardContent` and buttons in a `CardFooter`. |
| `Field` | `label`, `hint`, `error`, around one `Input`, `Textarea` or `SelectMenu`. It ties the label to it. |
| `Input`, `Textarea` | As in HTML. Without a `Field`, give an `aria-label`. |
| `SelectMenu` | `items` (`{ value, label }[]`), `value`, `onValueChange`. It is a button that opens a list, not a `<select>`. |
| `Picks` | The same props, for a few choices that are all in view |
| `Switch` | `label`, `checked`, `onCheckedChange` |
| `Dialog` | `title`, `trigger` or `open` with `onOpenChange`, `children` |
| `ConfirmDialog` | `title`, `description`, `confirmLabel`, `cancelLabel`, `destructive`, `onConfirm` |
| `Notice` | `tone` (`info`, `wait`, `stop`), `action`, `onDismiss` |
| `EmptyState` | `title`, `children`, `actions` |
| `Badge` | `variant` (`outline`, `ok`, `wait`, `destructive`) |
| `Meter` | `label`, `valueText`, `ratio` from 0 to 1 |
| `Markdown` | `content`. Safe for what a model wrote. |
| `ResizablePanelGroup` | Panes people can drag: `ResizablePanel`s (`id`, `defaultSize`, `minSize`, `collapsible`; a number is pixels) with a `ResizableHandle` between two. `orientation="vertical"` stacks them, `storageKey` keeps the sizes. The parent needs a height. |
| `AppShell` | A whole window: `items`, `value`, `onValueChange`, `brand`, `children`. Its side rail folds to icons with `⌘B`. `rail={useRail({ storageKey })}` keeps that. |
| `ThreadInbox` | Inbox sidebar for `AppShell` `railContent`: keeps only what needs you, is working, pinned or active up front, with a collapsed Settled shelf. Pair with `useThreadInbox({ items, activeId, storageKey })`. |
| `PageScroll`, `PageColumn` | A page that scrolls, in the same column as the messages. Put the composer in a `PageColumn` and everything keeps one left edge. |
| `StartScreen` | What an empty thread shows: a question and a few things to press |
| `FileBrowser` | `files`, `value`, `onValueChange`, `text`. Shows the files of a folder and what is in the chosen one. You read the files. |
| `HandoffDialog` | Passes a thread to another model: `onRouteChange`, `brief`, `onSubmit` |
| `Truncate` | One line of plain text, cut at the end |
| `Toaster`, `toast("Saved")` | Put `Toaster` in the app once |

Others: `PageHeader`, `CommandPalette`, `SettingsShell`, `CodeBlock`, `DiffView`, `StatusHud`, `HandoffRule`, `Swarm`. For the props of one: `node_modules/dranz/dist/ui/components/<Name>.d.ts`, a short file.

## Look

Tailwind CSS v4 with shadcn/ui's names: `bg-background`, `bg-card`, `text-muted-foreground`, `border`. For a problem, `text-stop-ink`. `src/main.tsx` follows the computer's light or dark setting with `data-theme="paper"` or `"night"` on `<html>`.

Controls are 28 pixels high, and 32 beside a text field.

## A page with two sides that also fits a phone

```tsx
import { useState } from "react";
import { Picks } from "dranz/ui";

export function TwoSides() {
  const [side, setSide] = useState<"talk" | "list">("talk");
  return (
    <main className="flex h-dvh flex-col">
      <header className="flex items-center gap-2 border-b px-4 py-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">My app</h1>
        {/* Only a phone has to choose. */}
        <Picks className="md:hidden" aria-label="View" items={[{ value: "talk", label: "Talk" }, { value: "list", label: "List" }]} value={side} onValueChange={setSide} />
      </header>
      <div className="flex min-h-0 flex-1">
        <section className={`min-w-0 flex-1 flex-col md:flex ${side === "talk" ? "flex" : "hidden"}`}>…</section>
        <aside className={`min-w-0 overflow-y-auto p-4 max-md:flex-1 md:block md:w-80 md:border-l ${side === "list" ? "block" : "hidden"}`}>…</aside>
      </div>
    </main>
  );
}
```

`min-w-0` on what may shrink, and `flex-wrap` on a row of buttons, keep a phone from scrolling sideways.
