# Add it to a site that exists

The site was there first. Do these steps in order. Installing is the sixth, not the first.

## 1. Study it blind

Assume nothing, also not from its name, its framework or what the person told you about it. Open it in a browser, 1440 and 390 pixels wide, and go through every page the way a visitor does. Keep a picture of each. Then read `package.json`, the main stylesheet, the layout, and the parts it uses most.

## 2. Map it

Write down in a few lines:

- each page, and what someone comes there to do
- its look: the names and values of its colours, font, corners, spacing, light or dark
- the parts it has: buttons, fields, menus, dialogs, messages, icons
- the versions of React and Tailwind CSS, and how it is served

## 3. Understand what is wrong

List what gets in a visitor's way, with the page and the reason: the main action is hard to find, one thing looks three different ways, nothing shows while it loads, an error says nothing, a phone scrolls sideways. Only what you saw.

## 4. Match the parts

For each thing the person wants, and each mistake, choose one:

- **The site has a part that does it.** Use that one.
- **It has one that is broken.** Mend it.
- **It has none.** Take one from the kit. The list with everyday names is at https://dranz.ai/llms.txt.

Never put two kinds of the same thing side by side, such as our button beside theirs. Show the person this list and the mistakes, and wait for a yes.

## 5. Fix the experience first

Mend what they agreed to, with the site's own parts, colours and words. One change at a time, and look at it after each.

## 6. Now add the kit

It needs React 19 and Tailwind CSS v4.

- **One part:** put `"registries": { "@dranz": "https://dranz.ai/r/{name}.json" }` in `components.json`, then for example `npx shadcn@latest add @dranz/composer`. It copies the source into the site.
- **Several parts, or an agent behind them:** `npm install dranz`, and one line in the main stylesheet:

```css
@import "tailwindcss";
@import "dranz/ui/theme.css";
```

What the site sets itself wins, wherever that line stands. The parts take its shadcn/ui colours, its `--font-sans` and its `--radius`. If it calls its colours something else, give those names their values: `:root { --primary: var(--brand); }`. On a site that is always dark, add `data-theme="dark"` to `<html>`. Never `"night"` or `"paper"`: those give the whole site the look of Dranz, which is for new apps.

**In a file of its own:**

```tsx
// src/Assistant.tsx
import { useAgent } from "dranz/react";
import { AskDock, Composer, MessageList } from "dranz/ui";

export function Assistant() {
  const agent = useAgent();
  const question = agent.approvals[0];
  return (
    <section aria-label="Assistant" className="flex h-96 flex-col gap-3">
      <MessageList className="min-h-0 flex-1" items={agent.messages} announcement={agent.announcement} empty="Ask something." />
      {question ? <AskDock key={question.id} request={question} onDecide={agent.answer} /> : null}
      <Composer {...agent.composer} />
    </section>
  );
}
```

Then place `<Assistant />` where the person wants it. The parts fill the width they are given.

**The server**, when an agent works behind it.
Write `server.ts` as in `AGENTS.md`. Then one of these:

- **Beside the site.** `serve(agent, { port: 4321 })`, and the site passes `/api/agent` on to it. In Vite: `server: { proxy: { "/api/agent": "http://127.0.0.1:4321" } }`.
- **In a server the site has.** `agent.handler` takes a `Request` and gives a `Response`. In Hono: `app.all("/api/agent/*", (c) => agent.handler(c.req.raw))`. In Next.js: `export const GET = agent.handler; export const POST = agent.handler;` in `app/api/agent/[...path]/route.ts`. It needs a server that stays up, not a serverless function.

It is for the people you give the link to, because the link carries the key. `agent.link("https://example.com")` makes it. A chat for every visitor of a public site is another thing: use the parts from `dranz/ui` with a server of your own.

## 7. Look again

Go through the same pages at the same two widths, beside the pictures from step 1. Only what you agreed on may be different. If anything else is, undo it.
