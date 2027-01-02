# Changelog

All packages share one version. The format follows [Keep a Changelog](https://keepachangelog.com).

## 0.2.2

- **Full access asks nothing any more.** If you already use Full, read this first. It used to ask before it deleted work, pushed, published, read keys or left the folder, and before every command where there is no sandbox. Now it does all of that without a question. Only these still stop it: what `.dranzpolicy.json` denies or wants a yes for, a chat that stays on this computer, and deleting the whole project, your home folder or a disk. `askEveryCommand` does not count in this mode. Use it for projects you trust, and switch to Auto for the others. A project you don't trust belongs in Docker.
- **Auto works by itself in the sandbox.** This is the mode that was called Scoped. It no longer asks about commands it can't read for certain, or that only look outside the folder, and not about web search or opening a page. It still asks before it deletes work, pushes, publishes or touches keys. Now it also finds a push, a publish or a deletion in a variable, an alias, a pipe into a shell or `python -c`. Without a sandbox it asks before every command that is not a read, as before.
- A pattern such as `src/*` is judged by the files that are there. It asks only when one of them holds keys.
- In code the modes keep their names: `ask`, `scoped_auto` and `full_auto`.
- MCP runs on the second version of the official SDK. Servers and clients made with the first one work as before. Without Claude Code an install has 77 packages fewer. If you give `startLoopbackMcpBridge` a server of your own, import `McpServer` from `@modelcontextprotocol/server`.
- Nothing in the package runs text as code any more.
- **A project can no longer name the program that fetches or pushes.** `remote.<name>.uploadpack` and `receivepack` in a project's own `.git/config` ran without a question when the remote was a folder on this computer. Now Git may not use such a folder until the person has said yes to the program. A normal `git clone` never brings these settings, a copied or unpacked project can.
- **Windows:** these ran without a question and now ask: `sort a.txt /o b.txt`, a here-string with a command behind it, quotes that a program reads in another way than the shell, a script in the folder that is named like a program, and a path on another computer. Undo works when the agent added a file. A turn is over only when its program is gone, so its folder can be moved or deleted.
- **On every system:** `uniq *.txt` asks, because it can write to the second file. So do `cd src > a.txt`, and a wildcard that stands for a file named like an option.
- **Starters:** the page's own server no longer gives out what the app saved in `data` when the folder has a second name, such as a short one on Windows. In an app you already have, compare `vite.config.ts` with the one in the starter.
- In a narrow window `MessageList` starts at the same left edge as the composer. It stood 12 to 15px further in.
- **Two programs can open the same new database at once.** One of them, or both, could stop with "database is locked", for example two agents that each start `dranz-mcp`.
- **A handoff without a word carries on with what was asked last.** The next agent got the first question of the thread as its task and answered that again. `goal` may now be empty in `handoff()`.
- **A search asks when it would read a key file, however deep the file lies.** Antigravity, Grok and custom agents were not asked about below six folders, and a command such as `grep -r` not below nine. A project with more than 1,500 files no longer makes those agents ask for every search.
- **Refining a prompt, planning a swarm, writing its report and summing up notes can't run anything.** In a thread with Scoped or Full access, Codex and the ACP agents could run a command or change a file in such a turn.
- **Councils.** `TeamOrchestrator.runCouncil` asks several agents the same question side by side. They work in the project folder and only read. Each then reads the others' answers, and the thread's agent writes what all agree on, where they disagree, and what only some said. In `Composer`, `councils` turns two or more names in a message into one, and `Swarm` shows it. With one name, a press on "With Claude too" brings in the agent that is chosen. The idea came from Theo and [T3 Code](https://github.com/pingdotgg/t3code).
- **Names count anywhere in a message,** not only at its start, and `@antigravity` and `@gemini` mean Antigravity. What is picked from the menu now stays in the text as a name. `onSubmit` gets the text as it was typed as a third value.
- **A swarm makes up no tasks.** When a plan failed, three tasks of our own were started, whatever was asked. Now the thread's agent answers by itself and one sentence says so. Listen to it with `onAlone`. When a plan breaks off half way, the tasks it has are finished and the report says that the rest is open.
- **A swarm that was stopped or failed can go on** with `resume`, and only what was not finished runs again. When it was stopped before its plan was complete, the rest is planned then. `Swarm` has `onGoOn`, `title` and `defaultFolded`.
- `delegate` takes `message`, what the person wrote, and saves it in the conversation. With `readOnly` the helper can look and not touch.
- **Four new parts:** `FileBrowser` (what changed, folder by folder, by name, and a file to read), `HandoffDialog` (who goes on, what it should do next, and the brief to check and change), `StartScreen` for an empty app or thread, and `Page` with `PageScroll` and `PageColumn`, in the column of the `MessageList`. They take data and callbacks and read nothing themselves.
- **On a phone, scrolling the `/` or `@` menu of the composer no longer runs what is under the finger.** The menu also opens over a dialog, not behind it.
- **The sidebar opens with large text in the browser too.** Its edge can be found on a phone held sideways, and messages from `Toaster` with `placement="top-bar"` stand beside it however wide it is.
- **Settings and messages follow the pane they stand in, not the window.** In a narrow pane of a wide window `SettingsShell` puts its categories on top, and `SettingsRow` its buttons below. If you gave `SettingsShell` with `layout="rail"` a `gap-` class, it no longer reaches the two columns.
- **Windows high contrast:** lamps, meters, spend bars, the lines of `DataBoundary`, switches, ticked boxes, the open tab and what is drawn on dark glass were not to be seen.
- With large text a press on the wall of `Memory` opened another note than the one under it.
- On a touch screen the model list shows every provider. The last ones were cut off. Between 448 and 512px the composer shows the permission mode as an icon, so the model's name keeps its room.
- An opened note is set in once, and the headings of `AuditLog` stand over their columns beside a scrollbar.
- **Starters have the kit's own quiet scrollbars.** In an app you already have, put `data-scrollbars="lit"` on `<html>` in `index.html`.
- **Stop ends a turn within a second, with every agent.** Pressed while Codex was busy, it was not heard: the turn hung for up to 15 minutes, and the next message was refused. Claude Code could take two seconds, and Ollama seven.
- With a local or HTTP model, Stop is heard while a tool server starts. It took up to 20 seconds.
- **An answer that was not finished says so.** When it was cut off for its length, refused, interrupted or out of steps, one line in the answer says it, with every agent and model, and the run does not count as finished. It was shown and counted as complete.
- **A tool server that did not start is named in the reply** of Claude Code, Codex, Antigravity, Grok and custom agents too, with the reason. Until now only the local and HTTP models said it, and elsewhere its tools were just missing.
- **Antigravity, Grok and custom agents are not ended while they write a long file.** After one sentence and four quiet minutes the turn was ended and shown as finished. One line counts as an announcement now, and such an agent has the usual 15 minutes. When an agent has written its report and never says that it is done, the turn still ends after four minutes, and the reply says so.
- **A turn you stop, or that fails, counts in what you have used.** With Claude Code, Codex, Antigravity, Grok and custom agents it counted as nothing. Totals go up from now on, and earlier turns stay as they are.
- **Out of credit is a limit and no longer counts against the model.** That holds for HTTP 402 from any service, an empty OpenAI account, Claude's billing error, and a used-up quota in Antigravity or another ACP agent. Runs that were recorded as failed before stay so.
- **OpenRouter, other OpenAI-style servers, Ollama and LM Studio are asked again when they are busy,** twice, as Venice was. One 429 ended the turn. `maxRetries` changes it on each adapter.
- `dranz-mcp` can give work to Grok. It and the agent server take their agents from one list, `BUILT_IN_ADAPTERS`.
- **Search finds a renamed thread by its new title.** It knew the old one only. Threads you have renamed already are found too, from the next start.
- The search of local and HTTP models says when there are more matches than it shows, and how many files were too large to look in. A model took the first 40 for all of them.
- **When nobody answers a question, no agent can blame it on you.** The reply says that nobody answered and nobody said no, and the step says so too (`refusedBy`). A turn that ends without a word carries one line that says why: nobody answered, you said no, or a rule was in the way. In `ApprovalDecision`, `refusedBy: "rules"` is for a no of your app's own.
- **Auto asks far less with Grok and Antigravity.** Their commands run in a sandbox now, as those of Claude Code and Codex do: 5 questions for a small job became none. Grok hands its commands to us. Antigravity uses its own sandbox with our rules, on macOS from version 1.6.7. A command that needs more than the sandbox gives asks first. What you say yes to runs as before, and so does everything in Ask first and Full.
- **No silent change of model.** When Claude declines and Claude Code lets another Claude answer, the reply says which one, and the turn is recorded under it.

## 0.2.1

- **Works on Node 22.18, as the README says.** In 0.2.0 every message failed there with "column index out of range". Node 24 was not affected.
- **Grok Build asks.** With `always-approve` in a person's own Grok settings it changed files and ran commands without a question, in every mode. Now what it does comes to the permission gate, also a search for hidden files and what its helpers run. Its steps and questions use the same words as those of the other agents.
- A step you said no to says "Not allowed", also when an agent asks about several at once. It said "Failed".
- The page in the README works in a new Vite app as it is, shows what went wrong, and says how to start.
- The README names the two packages `dranz/ui/terminal` needs.
- `serve` says so when the page is not built yet.
- `LivingGround` draws its ring in the margins again. In 0.2.0 it found no margin and stayed dark.
- The companion blinks every time again, breathes in small steps, and new colours rise smoothly to the last lamp.
- An app's own check can repeat only the step that failed, and says how.
- The Claude SDK is no longer listed as an optional peer. Apps that use Claude install it as before, and it is found beside the app, also with a strict package manager.

## 0.2.0

The first public version.

- **Start an app** with `npm create dranz@latest`. Six starters: `chat`, `records`, `coding-agent`, `team`, `local-venice` and `workbench`.
- **One package**, `dranz`, with the server, React hooks, components, providers, handoff, permissions, memory and MCP. Every component is also in a shadcn registry.
- **Agents:** Claude Code, Codex, Antigravity, Grok Build, Gemini CLI and other agents over the Agent Client Protocol, Ollama, LM Studio, Venice and any OpenAI-compatible service. Model lists come from the provider.
- **Handoff:** a conversation moves from one agent to another with its goal, your rules, what was tried and what failed.
- **Memory:** a rule you say yes to applies on every turn. Other notes show up when they fit. A note from a chat that stays on your computer stays there too.
- **Permissions:** three modes, a sandbox on macOS and Linux, and project rules in `.dranzpolicy.json`.
- **Teams:** several agents at once, each in its own Git worktree, joined at the end.
