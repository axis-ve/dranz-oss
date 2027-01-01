# The sandbox in detail

[SECURITY.md](../SECURITY.md) has the short version.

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
| Scoped | Asks for each website | Local servers only, asks before it retries with the internet. Before Codex 0.180: offline | Offline |
| Full | Open | Open | Open |
| Local only (`strict_local`) | Offline, also for local servers | Offline | Offline |

## Where Claude Code and Codex differ

- **Reading.** Codex may read outside the project, apart from the places for keys and your `denyPaths`. The sandbox of Dranz closes the whole home folder.
- **Local servers.** In Scoped, Claude Code and Codex may reach servers that already run on your computer. The sandbox of Dranz keeps commands from them.
- **The proxy for Claude Code.** Claude Code can't send a password to it, so another program on your computer could use it while a turn runs. It still asks you for each website.
