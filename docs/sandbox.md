# The sandbox in detail

[SECURITY.md](../SECURITY.md) has the short version.

## Modes

| | Ask first | Auto | Full access |
| --- | --- | --- | --- |
| Reads in the folder | Runs | Runs | Runs |
| Edits in the folder | Asks | Runs | Runs |
| Commands in a sandbox | Asks | Runs, also when the gate can't read all of it or it only looks outside the folder | Runs |
| Commands without a sandbox | Asks | Asks | Runs |
| Web search and opening a page | Asks | Runs | Runs |
| Deleting or discarding your work, pushing, publishing | Asks | Asks | Runs |
| Files with keys, showing or sending keys | Asks | Asks | Runs |
| The project's rules, Git's own files, `.claude`, `.vscode` and the like | Asks | Asks | Runs |
| File tools outside the folder | Asks | Asks | Runs |
| Tool servers and tools the kit doesn't know | Asks | Asks | Runs |
| Leaving the sandbox | Asks | Asks | Runs |
| Deleting the whole project, your home folder or a disk | Asks | Asks | Asks |
| What `.dranzpolicy.json` wants a yes for | Asks | Asks | Asks |
| What `.dranzpolicy.json` denies | Blocked | Blocked | Blocked |

A command that only reads in the folder, such as `ls`, runs in every mode. With `askEveryCommand` it asks too, except in Full access.

**Full access has no other brakes.** It is for projects you trust. Text in a file or on a page can tell an agent what to do, and in this mode nobody is asked before it does so. A project you don't trust belongs in Docker with Ask first or Auto: there it has no network. Full access opens the network in Docker too.

- **A sandbox stays on in Full access**, with the internet open. Claude Code and Codex may step out of it without a question. The commands of a model reached by an address or a key can't, so with `sandbox: true` they still see only the project.
- **Auto can lose files of the project.** A script, `node -e` or a line the gate can't read runs in the sandbox, and the project is open there. What you committed can be brought back.
- **The question about the whole project goes by the words of the command.** `rm -rf .` asks in Full access. `find . -delete` or a script that empties the folder does not.
- **Where a chat stays on this computer**, what reaches the network asks in Full access too, and commands in a sandbox have no network.
- **A saved rule for every agent** is asked about in Ask first and Auto. In Full access it stays a suggestion.

## What is locked

| | |
| --- | --- |
| Not readable | Your home folder, other projects, shared temporary folders and other drives. Only installed programs are open for reading, such as those of nvm, Homebrew, cargo, uv and `~/.local/bin` |
| Never readable, also when the project is your home folder | `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.npmrc`, `.netrc`, `.git-credentials`, `.config/gh` and other places for keys |
| Not writable without a yes | `.git/hooks`, `.git/config` and the other files Git starts programs from, a hooks folder named in `core.hooksPath`, `.gitattributes`, `.gitmodules`, `.husky`, `.vscode`, `.idea`, `.claude`, `.codex`, `.agents`, `.cloaky`, `.mcp.json`, `.dranzpolicy.json` |
| In a copy made with `git worktree add`, as each agent in a group gets | The history of the project can be read, and what the agent adds and commits is kept. The project's branches, settings, hooks and files outside the copy stay closed. If you made the copy and it is on a branch, its branches are open too |
| From your own rules | `denyPaths` and `requireApprovalPatterns` in `.dranzpolicy.json` |

macOS checks these by pattern at any depth. `bubblewrap` and Docker lock the files that exist when a command starts, in up to 40,000 folders. A command can still make a new one there, such as `.mcp.json`, and you are told about it. On Linux, the kit probes `bubblewrap` inside a real namespace before enabling it; if the kernel or container blocks unprivileged user namespaces (for example under Ubuntu 24.04 AppArmor defaults), commands fail closed to asking instead of crashing. Claude Code and Codex get a list with everything at the top of the project and up to 512 places below it.

## Network

| Mode | Dranz on macOS, and Claude Code | Codex | Linux with `bubblewrap` |
| --- | --- | --- | --- |
| Ask first | Offline until you say yes | Offline | Offline |
| Auto | Asks for each website | Local servers only, asks before it retries with the internet. Before Codex 0.180: offline | Offline |
| Full access | Open | Open | Open |
| Local only (`strict_local`) | Offline, also for local servers | Offline | Offline |

## Where Claude Code and Codex differ

- **Reading.** Codex may read outside the project, apart from the places for keys and your `denyPaths`. The sandbox of Dranz closes the whole home folder.
- **Local servers.** In Auto, Claude Code and Codex may reach servers that already run on your computer. The sandbox of Dranz keeps commands from them.
- **The proxy for Claude Code.** Claude Code can't send a password to it, so another program on your computer could use it while a turn runs. It still asks you for each website.
