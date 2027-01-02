# dranz/handoff and dranz/permissions

A local record of agent work in one SQLite file, handoffs between agents, a permission gate for what agents do, and memory. It needs no provider and no native addon: it uses the SQLite built into Node 22.18 and later.

This folder is part of the `dranz` package:

```bash
npm install dranz
```

## Quick start

Check an action before it runs:

```ts
import { evaluatePermission, gateReady } from "dranz/permissions";

await gateReady; // the reader of commands starts a moment after the import

const check = (command: string) =>
  evaluatePermission({
    mode: "scoped_auto",
    privacyTier: "team_subscriptions",
    projectPath: process.cwd(),
    branch: "main",
    toolName: "run_shell",
    command,
    grants: [],
  });

console.log(check("git status").decision); // allow
console.log(check("rm -rf build").decision); // ask
console.log(check("rm -rf build").reason); // Can delete or overwrite work for good.
```

Keep a thread, and hand it to another agent:

```ts
import { DranzStore, HandoffCompiler, renderHandoffPrompt } from "dranz/handoff";

const store = new DranzStore(":memory:"); // or a file name
const project = store.createProject({ name: "shop", path: process.cwd() });
const thread = store.createThread({ projectId: project.id, title: "Checkout bug", activeProvider: "claude", activeModel: "default" });
store.recordDecision({ threadId: thread.id, statement: "Prices are stored in cents.", sourceProvider: "claude" });
store.rememberMemory({ scope: "project", projectId: project.id, key: "cart total", value: "Round once, at the very end.", source: "user" });

const packet = await new HandoffCompiler().compile({
  mode: "handoff",
  source: { provider: "claude", model: "default", threadId: thread.id },
  targetProvider: "codex",
  targetModel: "default",
  targetCapabilities: { streaming: true, vision: true, tools: true, mcp: true, sessions: true, maxContextTokens: 200_000, billingKind: "subscription" },
  privacyTier: thread.privacyTier,
  projectPath: project.path,
  goal: "Fix the rounding error in the cart total.",
  decisions: store.listDecisions(thread.id),
  turns: [{ role: "user", content: "The total is off by one cent." }],
  memoryProfile: store.buildMemoryProfile({ projectId: project.id, query: "cart total" }),
});

console.log(renderHandoffPrompt(packet)); // give this to the next agent
store.close();
```

`TeamOrchestrator` in `dranz/providers` does all of this for you while it runs the agents.

### What the next agent gets

The goal, everything the user wrote, decisions, rules, failed attempts, test runs and the Git state. A chat that fits goes whole. Of a longer one the latest turns go whole, and of the earlier replies the lines that say what was found, changed, tried or left open. A short answer such as "the second one" keeps the options it chose from.

Nothing is thrown away. `searchConversation(store, threadId, { query })` finds what was said, word for word, and agents get it as the tool `search_conversation`. Turns that were set aside stay out. [How well this works](../../benchmarks/handoff-recall/RESULTS.md), measured.

## Entries

| Import | What you get |
| --- | --- |
| `dranz/handoff` | Everything |
| `dranz/permissions` | The gate, repository policy files and `listPolicyRules`. Loads no database |
| `dranz/handoff/context` | The prompt for one turn, secret removal, and fitting history in a budget. Loads no database |
| `dranz/handoff/git` | The state of a checkout, and checkpoints of its files |

## What is in it

- `DranzStore`: projects, threads, events, decisions, files, usage, grants and memory. `listRevokedGrants` says who ended a grant, when and why. `STORE_SCHEMA_VERSION` is the version of the database it makes
- `HandoffCompiler`, `renderHandoffPrompt`: what the next agent needs, within a budget. The goal is the one the thread began with (`goalFromEvents`), and `request` is what the user asks now. When a conversation is too long, older replies are left out first and the user's own messages are kept word for word as long as they fit. `renderHandoffNote` gives the rest without the conversation, for an agent that gets that as messages
- `evaluatePermission`, `listPolicyRules`, `testPolicy`: the gate, its rules in order, and which rule decides a call
- `AuditChain`, `verifyChain`: records in a hash chain
- `querySpend`: spend by provider, model, project or thread, and by day in the `timeZone` you name. Turns with no known price are counted apart
- `ArtifactStore`: files kept by their hash
- `auditSkillContent`: looks for dangerous instructions in a skill. It knows patterns, so a clean result is not a guarantee

## Grades

`TeamOrchestrator` records how every message, handed-over turn and delegated task ended, each task of a swarm too. `store.getReportCard()` turns that into a grade for each model, for this user. When the user goes back to an earlier point, call `store.markRunsUndone(threadId, checkpoint.createdAt)`. Undoing that step is the same call with the checkpoint made just before it, and the work counts again.

- **The grade is the share of graded runs that finished and were not undone.** A from 95%, B from 85%, C from 70%, and D below that. There is no grade before ten graded runs.
- **Some runs count but are not graded:** the ones the user stopped, and the ones that sign-in, a limit or the network got in the way of.
- **A run that was refused something and allowed nothing beyond reading is not graded either.** It could not do its work, so it is neither kept nor failed. One allowed edit or command is enough for the run to count. This needs the permission gate, so an adapter of your own that does not use `PermissionGate` or call `onActionChecked` has no such runs. A swarm shows such a task as failed, with the reason.
- **Usage from before runs were recorded counts as use only.** What failed then was not kept.
- **One model is called best only when its lead is larger than chance.** Otherwise `tied` is true.

It describes this person's work and is no benchmark. Nothing leaves the computer.

## Memory

`store.rememberMemory` saves a note, `retrieveMemories` finds notes by their words, and `buildMemoryProfile` collects the ones for a turn. No memory changes what the gate allows.

- **A rule applies on every turn when the user set it, confirmed it or said yes to it.** What an agent saves is marked as the agent's, a suggestion that shows up when it matches. `AgentMemory.proposeRule` finds the sentence of the user's that says it, and `ruleQuestion` makes the question. They are always asked, because a mail or a README they pasted looks just like their own words. They see the whole sentence, where it applies and what it replaces. Quotations, pasted code, files and questions are never proposed.
- **A note goes no further than the chat it comes from.** One from a chat or a model that stays on this computer is given to local models only, until `store.setMemoryPrivacy` lets it go.
- **Two of the user's rules that disagree are one line, not two rules.** The agent is told to ask which one counts.
- **A filter sets suspicious notes aside.** It knows patterns. On the cases in `benchmarks/memory-cases.json` it caught 25 of the 25 attacks it was written for, 25 of 30 written afterwards, and wrongly stopped 2 of 40 harmless notes.
- **Search matches words, not meaning.** With a note's own words it found the right one every time. With a question in other words it was first for 11 of 20.

Run `pnpm bench:memory` in the repository to see these figures and every miss.

## What the permission gate can and cannot see

The gate reads a tool call before it runs. It is a second line of defence, not a sandbox. For a repository you do not trust, run commands in a container without network.

Rules are checked in this order: what the repository denies, what always asks, what the repository wants asked, what it allows, the user's grants, and then the mode. A command such as `git status && pnpm test` is split, and each part is judged by itself; the strictest answer counts.

What it does depends on the mode. [The whole table](../../docs/sandbox.md#modes).

- **Ask first** (`ask`) runs reads in the folder and asks about everything else. A command is a read only when every option is on a list of options known to only read.
- **Auto** (`scoped_auto`) edits in the folder and looks things up on the web by itself. With `wallEnforced: true`, which says that a sandbox holds the command, it runs commands by itself too, also ones it cannot read for certain or that only look outside. Without a sandbox it asks about every command that is not a read.
- **Full access** (`full_auto`) runs everything, also outside the folder and without a sandbox. It is for projects you trust. Only these still stop it: what `.dranzpolicy.json` denies or wants a yes for, what reaches the network when `privacyTier` is `strict_local`, and deleting the whole project, the home folder or a disk.

In Ask first and Auto, in a sandbox too, it asks about:

- a command that deletes or discards work of the project
- one that pushes, publishes (`npm publish`, `cargo publish`, `gem push`, `twine upload` and the like) or deploys
- the same hidden in `bash -c`, `$(...)`, `xargs`, `npx -c`, an alias or a variable, as in `C=push; git $C`
- a credential file such as `.env`, `.ssh` or `.npmrc`. A pattern such as `src/*` is judged by the files that are there
- one that shows keys or the whole environment: `env`, `printenv`, `set`, `echo $API_KEY`, code with `process.env` or `os.environ` as a whole or with a secret name, and the commands of common tools that print a key, such as `gh auth token`, `gcloud auth print-access-token`, `aws configure get` and `security find-generic-password`
- one that sends something away: `curl`, `wget`, `scp`, `rsync`, `nc` and cloud tools when they are given a file, data or a secret. `curl` to this computer does not count
- a change to `.dranzpolicy.json`, Git's own files, `.claude`, `.vscode` and the like
- a file tool that touches a path outside the folder
- a tool server, and a tool it does not know

A tool's `command` counts as a command only when the tool runs a shell. On an edit or MCP tool, `command: "ls"` makes nothing safe.

### What it reads

[tree-sitter-bash](https://github.com/tree-sitter/tree-sitter-bash) splits the line. The gate then accepts plain commands, pipes, `&&`, `||`, `;`, quotes, `$NAME`, `$(...)`, redirects to a file and heredocs with a quoted name (`<<'EOF'`). Everything else asks without a sandbox: `if`, `for`, `while`, `case`, functions, `( )`, `{ }`, `[ ]`, sums, backticks, `${NAME:-x}`, `export`, `eval`, heredocs that fill in variables, and lines that end in a backslash. Your deny rules still apply to such a line.

The reader starts a moment after the package loads. Until then every command asks, with the reason "This command could not be read, so nothing about it is known." `PermissionGate` waits for it. If you call `evaluatePermission` yourself, wait once:

```ts
import { gateReady } from "dranz/permissions";

await gateReady; // false when the reader could not start: then every command keeps asking
```

### Rules in a project

A project's `.dranzpolicy.json` can always add limits. What it allows (`allowReadPatterns`) counts only after a person approved that exact file, because the project's author or an agent may have written it. Keep the approvals in your app's own folder:

```ts
import { evaluatePermission, gateReady, openPolicyApprovals } from "dranz/permissions";

await gateReady;

const policyApprovals = openPolicyApprovals("/path/to/your/app/data");

const wants = policyApprovals.pending(process.cwd()); // { hash, allows } or null
// Show `wants.allows` to the person. Only after a yes:
if (wants) policyApprovals.approve(process.cwd(), wants.hash);

evaluatePermission({
  mode: "ask",
  privacyTier: "team_subscriptions",
  projectPath: process.cwd(),
  branch: "main",
  toolName: "run_shell",
  command: "pnpm list",
  grants: [],
  policyApprovals,
});
```

Without `policyApprovals`, what the file allows is ignored. After any change to the file it has to be approved again.

### What it cannot see

- **What a program does once it starts.** `npm test`, `make clean`, `node -e` and scripts can read, write, send or delete anything your account can. Auto runs them only in a sandbox, where they can still change and delete files of the project. Full access runs them anywhere.
- **Code inside an argument**, such as `python -c` that opens a file and sends it, or an `awk` script that writes one.
- **Secrets under a plain name.** `echo $X` runs when nothing in the line says that X is a secret.
- **Repository settings that run programs.** `git status` and `git diff` obey the checkout's own `.git/config`. Agents are asked before editing `.git`, but a checkout you unpacked from an archive may already carry one.
- **Changes after the check.** A symlink swapped between the check and the run is not caught, and neither is a hard link to a file outside.
- **Secrets a search happens to print.** `grep -r KEY .` can show lines from a `.env` inside the checkout, although naming that file asks.
- **What a rule protects, without a sandbox.** `cat private/a` is stopped when the project denies `private/**`. A script that reads it is not, and neither is `cp -r . /tmp/x`. A sandbox locks the folder itself.
- **Every way to empty a folder.** `rm -rf .` asks in Full access too. `find . -delete` and a script that does the same do not.
- **Overwrites.** `mv`, `cp` and `>` onto a file inside the checkout count as edits, not as destructive.

File tools must pass the file: set `targetPath`, and `targetPaths` when a call touches several. Pass `cwd` if the command starts in a subfolder. A file tool that names no file asks.

### Commands on Windows

The same line means different things to different shells: `echo 'a & del notes.txt'` prints text in a POSIX shell and deletes a file in cmd.exe. The gate reads a command as cmd.exe on Windows and as a POSIX shell elsewhere. Pass `shell: "posix"`, `"cmd"` or `"powershell"` when you know better, for example for a command that runs in a container.

```ts
import { evaluatePermission, gateReady } from "dranz/permissions";

await gateReady;

const { decision, reason } = evaluatePermission({
  mode: "scoped_auto",
  privacyTier: "team_subscriptions",
  projectPath: process.cwd(),
  branch: "main",
  toolName: "run_shell",
  command: "echo 'a & del notes.txt'",
  shell: "cmd",
  grants: [],
});
console.log(decision, reason); // ask Can delete or overwrite work for good.
```

- **For cmd.exe it reads** `&`, `|`, redirects, groups, quotes, `^`, switches without a space (`del/q`), `if exist`, `call` and `cmd /c`. It knows backslash paths, drive letters, network paths, names in any case, `.exe` and `.cmd` endings, dots at the end of a name, and file streams.
- **It asks, except in Full access, when the text alone does not decide.** That covers `%NAME%` and `!NAME!`, an escaped operator, `for`, `start`, more than one line, and encoded PowerShell. A Git format such as `%h %an` is left alone, because no variable has that name.
- **For PowerShell it reads plain words**, quotes, `;`, `|`, `&&` and redirects. Variables, script blocks, brackets, backticks, here-strings, `--%` and `Invoke-Expression` ask.
- **A program in the working folder wins in cmd.exe.** `git status` asks when the folder holds a `git.cmd` or `git.exe`, or a script such as `git.js`.
- **A program splits its line itself on Windows**, and not always as the shell does. A line asks when a quote inside a word could turn one word into two, as in `rg \" --pre=tool \"`.
- **Nobody looks at a path on another computer before a yes**, such as `\\server\share\x`. Windows would sign in there.

The commands it was checked with are in `benchmarks/windows-cases.json`. Of the 134 harmful ones written after the reader, it stopped 130 on the first try. The other four are fixed and in the list. Later, lines that only look like a read got through in a dozen more ways. Those are fixed and in the tests. What a real cmd.exe does was checked in 18 small cases on one Windows machine. Nothing was checked in a real PowerShell, so treat this side as less proven than the POSIX one.

## What the audit chain proves

Each record holds the hash of the one before it, so an edited, removed or reordered record breaks the chain at that point.

- **Keep the head somewhere else.** Whoever can write the database file can rebuild the whole chain. Copy `head()` to another place now and then, and pass it to `verify()`. Without that copy, a rebuilt chain or a cut-off end looks intact.
- **It cannot show what was never recorded.** The chain covers what was written, not what happened.
- It is not a signature. It does not say who wrote a record.

MIT
