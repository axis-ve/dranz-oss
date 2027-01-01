# dranz

Build your own AI app: the chat, the questions before something happens, the model menu, and the server behind them. React 19, MIT licence.

## Start

```bash
npm create dranz@latest my-app
```

It asks what you want to build and which AI should answer: Claude Code, Codex, Grok Build, Ollama, LM Studio, Venice or your own server. Then:

```bash
cd my-app && npm install && npm run dev
```

Open the link it prints after the word Open. That's your app, and the code is yours.

**New here?** [Your first app with Dranz](https://dranz.ai/research/your-first-app) goes through every step, and teaches your app something only you know.

You need Node 22.18 or newer. You don't need an account with us.

## Add it to an app you have

```bash
npm install dranz
```

A server, in `server.ts`:

```ts
import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: ["ollama"],
  tools: false, // a chat only: no files, no commands
});

await serve(agent, { web: "dist" });
```

A page, in `src/App.tsx`:

```tsx
import { useAgent, useModels } from "dranz/react";
import { AskDock, Composer, MessageList, ModelPicker } from "dranz/ui";

export function App() {
  const agent = useAgent();
  return (
    <main className="flex h-dvh flex-col gap-3 bg-background p-4 text-foreground">
      <MessageList className="min-h-0 flex-1" items={agent.messages} announcement={agent.announcement} empty="Ask something." />
      {agent.approvals[0] ? <AskDock request={agent.approvals[0]} onDecide={agent.answer} /> : null}
      <Composer {...agent.composer} modelSlot={<ModelPicker {...useModels()} />} />
    </main>
  );
}
```

And one line in your stylesheet, with Tailwind CSS v4:

```css
@import "tailwindcss";
@import "dranz/ui/theme.css";
```

With Claude Code, use `providers: ["claude-code"]` and also run `npm install @anthropic-ai/claude-agent-sdk`.

## More

- [Every component](https://dranz.ai/components), to try, or to copy into your project with `npx shadcn@latest add @dranz/composer` (add `"@dranz": "https://dranz.ai/r/{name}.json"` under `registries` in `components.json` first)
- [Guides](https://dranz.ai/research): a shop, a coding agent, a team of agents
- [Everything you can import](https://github.com/axis-ve/dranz-oss/blob/main/docs/imports.md)
- **Building with a coding agent?** Give it the skill, `npx skills add axis-ve/dranz-oss --skill build-with-dranz`, or tell it to read `node_modules/dranz/AGENTS.md` first.

## License

MIT — Copyright (c) 2026 Neo Intelligence Tech, Inc. See [LICENSE](LICENSE).
