# Security

## Report a problem

Please don't open a public issue. Use **Security → Advisories → Report a vulnerability** on GitHub, or write to [hello@dranz.ai](mailto:hello@dranz.ai).

Tell us the package and version, your system and Node version, and the steps that show the problem. You get an answer within 48 hours and a first assessment within 5 working days. We agree on the day of publication with you, and name you in the advisory unless you'd rather not be named.

Fixes go into the newest `0.2.x` of `dranz` and `create-dranz`.

## What protects you

**A sandbox of the operating system.** Commands and tool servers run in `sandbox-exec` on macOS and `bubblewrap` on Linux. They can write in the project and in a temporary folder of their own. They can't read the rest of your home folder, apart from the programs you have installed there. With Claude Code and Codex it is always on. With Ollama, LM Studio, Venice and other servers, switch it on with `sandbox: true` in `createAgentServer`. Without it, they ask before every command that does more than read. Antigravity and other agents you connect through ACP run their commands themselves, so the kit has no sandbox around those.

**Files that can start programs later are locked**, such as Git hooks, `.vscode`, `.claude`, `.mcp.json` and `.dranzpolicy.json`. An agent has to ask before it changes one. Your yes opens that file for that one command. What you change yourself, in your own editor, always stays.

Two ways in are not stopped, and you are told each time which file it was:

- A command can move in a whole folder from its temporary folder, with such a file inside.
- On Linux and in Docker, a command can make a new file of this kind, such as `.mcp.json`. Only what is there when the command starts is locked. macOS locks new ones too.

**Questions before things that can't be taken back.** In Ask first and in Auto, an agent asks before it deletes work, publishes, pushes, reads files with keys, or changes the project's rules. Without a sandbox it also asks before every command that does more than read. This check only reads the command. It never starts a program to find out.

**Full access has no such questions.** An agent can then delete, push, publish, read your keys and change files anywhere, without asking. Only these still stop it: what `.dranzpolicy.json` denies, what it wants a yes for, a chat that is set to stay on this computer, and deleting the whole project, your home folder or a disk. Use it only for projects you trust. A project you don't trust belongs in Docker, with Ask first or Auto: Full access opens the network there too.

**Keys stay out where they can be recognized.** Commands start without variables that have the name of a key, or a value with the form of one. In what this kit sends to a cloud model, keys and passwords are replaced first: in your messages, the conversation, saved notes and the answers of its own tools. A filter knows forms and names. A password that is an ordinary word, or a key with nothing beside it that says what it is, can get through.

**What stays on this computer stays out of notes too.** A note from a chat that runs only here is given to local models only, until you let it go.

## Keys

**What you write is kept as you wrote it.** Chats are in a database that only your account on this computer can open. Keys are taken out on the way to a cloud model, not before saving. The same goes for a backup of that folder.

**If a key gets out**, in a chat, a commit or a log: make a new one at the provider and switch the old one off there first. That is the only step that stops it. Then put the new key in, and delete the chat or the line that held the old one.

**An `.env` file is plain text.** `chmod 600 .env` keeps other accounts on the computer out of it, and Git should ignore it. The starters do.

## What it does not do

- **No sandbox means more questions, not less safety.** On Windows, and on Linux without `bubblewrap`, every command that does more than read asks first. Full access is the exception: it runs them without a sandbox and without a question.
- **The sandbox is a second line of defense, not a guarantee.** For a repository you don't trust, use the Docker computer with Ask first or Auto. It has no network then.
- **Claude Code, Codex and Antigravity read files by themselves.** What they read with their own tools goes to their own service as it is, and this kit can't filter it. With Claude Code and Codex, a file with keys asks first, and `denyPaths` in `.dranzpolicy.json` keeps any other file from them. Antigravity decides by itself when it asks.
- **Claude Code and Codex use their own sandboxes**, set up by this kit. They differ in a few points. See [docs/sandbox.md](docs/sandbox.md).
- **A command can start a script of your project**, and the script does what it does. The sandbox holds it, but a script that publishes or deletes files of the project is not seen as such. In Auto it runs without a question.
- **A rule in `.dranzpolicy.json` is matched with the words of a command.** In a sandbox, the paths it denies are locked as well. In Full access without a sandbox, a script, or a command that copies the whole folder, still reaches them.
- **The skill check finds known bad patterns.** It is no proof that a skill is safe.

## Where to look

Reports about these parts help most:

- the sandbox: `packages/providers/src/sandbox.ts`, `wall.ts`, `wall-proxy.ts`
- the questions: `packages/handoff/src/permissions.ts`, `command-check.ts`
- redaction: `packages/handoff/src/dlp.ts`
- memory: a note that becomes a rule without the person asking for it
- the server and its keys: `packages/agent`, `packages/mcp`
