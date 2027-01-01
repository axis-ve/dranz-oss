# Add your own parts

How to plug your own provider, tools, rules, skills and components into Dranz OSS. Each section stands alone. The examples start from the server in the [README](README.md).

Everything below imports from the single `dranz` package:

```bash
npm install dranz
```

The examples that name `"claude-code"` also need `npm install @anthropic-ai/claude-agent-sdk`.

## A provider

**A server that speaks the OpenAI API** needs an address and a key, no code:

```ts
import { createAgentServer } from "dranz/server";

export const agent = createAgentServer({
  providers: [
    "claude-code",
    { id: "our-models", providerLabel: "Our models", baseUrl: "https://models.example.com/v1", apiKey: process.env.OUR_KEY },
  ],
  project: "./my-project",
});
```

`id` is a name of your own: lower case letters, digits, dots, dashes and underscores. Each provider needs a different one. Left out, it is `lmstudio` for a server on this computer and `venice` for any other, so give one when you have several. `providerLabel` is what people see.

**Anything else** is a `ProviderAdapter`: say what is available, and run one turn.

```ts
import type { ProviderAdapter, ProviderTurnRequest, ProviderTurnCallbacks } from "dranz/types";

const capabilities = {
  streaming: true, vision: false, tools: false, mcp: false, sessions: false,
  maxContextTokens: 32_000, billingKind: "local_free" as const,
};

export const echo: ProviderAdapter = {
  id: "echo",
  label: "Echo",
  capabilities,
  async probe() {
    return {
      id: "echo", label: "Echo", available: true, billingKind: "local_free", capabilities,
      models: [{ id: "echo", label: "Echo", isDefault: true }],
    };
  },
  async runTurn(request: ProviderTurnRequest, callbacks?: ProviderTurnCallbacks) {
    const started = Date.now();
    callbacks?.onDelta?.(request.prompt);
    return {
      provider: "echo", model: request.pin.model, text: request.prompt,
      inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, durationMs: Date.now() - started,
    };
  },
};
```

Pass it in `providers` like any other. When `probe` throws, the provider is shown as not available, with the words you threw. Three rules keep it honest:

- **Read the model list from the provider.** If it cannot be read, return no models and say why in `modelsError`. Never return a list from memory.
- **Never swap a pinned model** for another one. Throw a `ProviderError` instead. Its `code` says what went wrong.
- **Ask before acting.** If your agent runs tools, put each call through the gate. `dranz/providers/kit` has the pieces the built-in adapters use: `PermissionGate`, `runToolLoop`, `LiveModelList` and `IdleWatchdog`.

## Tools

Give the agent an MCP server, by command or by address:

```ts
import { createAgentServer } from "dranz/server";

export const agent = createAgentServer({
  providers: ["claude-code"],
  project: "./my-project",
  mcpServers: [
    { name: "tickets", command: "node", args: ["./tools/tickets.js"] },
    { name: "docs", url: "http://127.0.0.1:4100/mcp" },
  ],
});
```

Only the servers you name are started. Ones from a person's own Claude Code or Codex settings stay off unless you build the adapter with `personalMcpServers: true`. Each call goes through the permission gate.

With a model reached by an address or a key, such as Ollama, a tool server has 20 seconds to start and each call 10 minutes. The reply names a server that did not start, and why. Claude Code, Codex and ACP agents start the servers themselves and have limits of their own.

A tool of your own needs no server. Write it with `defineTool`, in the same file:

```ts
import { createAgentServer, defineTool, z } from "dranz/server";

export const agent = createAgentServer({
  providers: ["claude-code"],
  project: "./my-project",
  tools: [
    defineTool({
      name: "read_page",
      description: "Reads a page of our handbook.",
      input: z.object({ page: z.string() }),
      ask: false, // it only reads
      run: async ({ page }, { signal }) => {
        const res = await fetch(`http://127.0.0.1:4100/${encodeURIComponent(page)}`, { signal });
        return res.text();
      },
    }),
  ],
});
```

`signal` is aborted when the person stops the turn. Pass it on, so that your work stops too.

## Rules for a project

Put a `.dranzpolicy.json` in the project's folder:

```json
{
  "allowReadPatterns": ["pnpm list*"],
  "requireApprovalPatterns": ["git push"],
  "denyPatterns": ["npm publish"],
  "denyPaths": ["infra/production/**"]
}
```

A file like this can tighten the rules at once. What it allows (`allowReadPatterns`) counts only after a person approved that exact file: see [Rules in a project](packages/handoff/README.md#rules-in-a-project). It cannot switch off the checks for credentials, for commands that show keys or send files away, for paths outside the project, or for commands that delete work.

See which rule decides a call, without running it:

```ts
import { evaluatePermission, gateReady } from "dranz/permissions";

await gateReady; // the reader of commands starts a moment after the import

const verdict = evaluatePermission({
  mode: "scoped_auto",
  privacyTier: "team_subscriptions",
  projectPath: process.cwd(),
  branch: "main",
  toolName: "run_shell",
  command: "rm -rf build",
  grants: [],
});
console.log(verdict.decision, verdict.reason); // ask Can delete or overwrite work for good.
```

## Skills

Check a skill file before you give it to an agent:

```ts
import { auditSkillContent } from "dranz/handoff";

const audit = auditSkillContent("# Release notes\n\nWrite one line for each merged change.", "SKILL.md");
console.log(audit.safe, audit.findings);
```

It looks for known patterns, such as instructions to send secrets away or text hidden with invisible characters. A clean result is not a guarantee, so read the file too.

## Components

The hooks return plain data, so your own component can take the place of any part:

```tsx
import { useAgent } from "dranz/react";
import { Composer } from "dranz/ui";

export function Plain() {
  const agent = useAgent();
  return (
    <>
      {agent.messages.map((message) => (
        <p key={message.id}>{message.text}</p>
      ))}
      <Composer {...agent.composer} />
    </>
  );
}
```

To change the look, set the same names shadcn/ui uses, after the kit's stylesheet:

```css
:root {
  --primary: #0b57ff;
  --primary-foreground: #ffffff;
  --radius: 6px;
}
```

To change how a component is built, copy it into your project with the shadcn CLI and edit it there.
