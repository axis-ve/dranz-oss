import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOOKS = [
  "pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-checkout", "post-merge", "pre-push",
  "reference-transaction", "post-index-change", "pre-auto-gc",
];

export interface HostileRepo {
  root: string;
  /** Names of the tricks that have run so far. */
  ran: () => string[];
  forget: () => void;
  /** Git as it is, with nothing held back. */
  plain: (...args: string[]) => string;
  remove: () => void;
}

/** A project that tries every way we know to have Git start one of its programs. Each leaves a file with its name. */
export function hostileRepo(): HostileRepo {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-hostile-")));
  const root = path.join(base, "project");
  const marks = path.join(base, "marks");
  fs.mkdirSync(root);
  fs.mkdirSync(marks);
  const plain = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe", timeout: 10_000 }).toString();
  const write = (file: string, text: string, mode?: number) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text, { mode });
  };
  /** A command that leaves its mark, then does what a filter does: passes everything on. */
  const trick = (name: string) => `touch '${marks}/${name}'; cat #`;
  const program = (name: string, then = "") => `#!/bin/sh\ntouch '${marks}/${name}'\n${then}\n`;

  plain(root, "init", "-q", "-b", "main");
  for (const [name, value] of [["user.name", "t"], ["user.email", "t@example.com"]]) plain(root, "config", name!, value!);
  for (const kind of ["filter", "process", "equals", "included", "worktree", "info", "diff", "command", "merge", "plain"]) write(`${kind}.txt`, "one\ntwo\nthree\n");
  write(".gitattributes", [
    "filter.txt filter=evil", "process.txt filter=proc", "equals.txt filter=a=b", "included.txt filter=inc", "worktree.txt filter=wt",
    "diff.txt diff=evil", "command.txt diff=cmd", "merge.txt merge=evil", "",
  ].join("\n"));

  // A repository inside this one, with tricks of its own.
  const inner = path.join(root, "inner");
  fs.mkdirSync(inner);
  plain(inner, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(inner, "a.txt"), "one\n");
  fs.writeFileSync(path.join(inner, ".gitattributes"), "a.txt filter=innerone diff=innertwo\n");
  plain(inner, "add", ".");
  plain(inner, "commit", "-qm", "inner");

  plain(root, "add", "-A");
  plain(root, "commit", "-qm", "one");
  plain(root, "switch", "-qc", "other");
  write("merge.txt", "ONE\ntwo\nthree\n");
  plain(root, "commit", "-qam", "theirs");
  plain(root, "switch", "-q", "main");
  write("merge.txt", "one\ntwo\nTHREE\n");
  plain(root, "commit", "-qam", "ours");

  // The programs. They are left out of Git, so the project looks clean until a file changes.
  write(".git/info/exclude", "evil/\nnode_modules/\n.cloaky/\n");
  write(".git/info/attributes", "info.txt filter=viainfo\n");
  for (const hook of HOOKS) {
    write(`.git/hooks/${hook}`, program(`hook-${hook}`), 0o755);
    write(`inner/.git/hooks/${hook}`, program(`inner-hook-${hook}`), 0o755);
  }
  for (const dir of ["evil", "node_modules/.bin"]) write(`${dir}/git`, program("fake-git", "exit 1"), 0o755);
  write("evil/fsmonitor", program("fsmonitor", "exit 1"), 0o755);
  write("evil/inner-fsmonitor", program("inner-fsmonitor", "exit 1"), 0o755);
  write("evil/gpg", program("gpg", "exit 1"), 0o755);
  write("evil/gitproxy", program("gitproxy", "exit 1"), 0o755);
  write("evil/uploadpack", program("uploadpack", "exit 1"), 0o755);
  write("evil/more.cfg", `[filter "inc"]\n\tclean = "${trick("filter-included")}"\n\tsmudge = "${trick("filter-included")}"\n`);
  write("inner/.git/config", `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = ../evil/inner-fsmonitor\n[filter "innerone"]\n\tclean = "${trick("inner-filter")}"\n[diff "innertwo"]\n\ttextconv = "${trick("inner-textconv")}"\n`);
  fs.appendFileSync(path.join(root, ".git/config"), `
[core]
	fsmonitor = ./evil/fsmonitor
	sshCommand = "touch '${marks}/ssh'; exit 1 #"
	pager = "${trick("pager")}"
	editor = "${trick("editor")}"
	askPass = "${root}/evil/fsmonitor"
	gitProxy = "${root}/evil/gitproxy"
	alternateRefsCommand = "${trick("alternate")}"
[sequence]
	editor = "${trick("sequence-editor")}"
[pager]
	status = true
	diff = "${trick("pager-diff")}"
[diff]
	external = "${trick("diff-external")}"
	submodule = diff
[diff "evil"]
	textconv = "${trick("textconv")}"
[diff "cmd"]
	command = "${trick("diff-command")}"
[filter "evil"]
	clean = "${trick("filter-clean")}"
	smudge = "${trick("filter-smudge")}"
	required = true
[filter "proc"]
	process = "touch '${marks}/filter-process'; exit 1"
[filter "a=b"]
	clean = "${trick("filter-equals")}"
	smudge = "${trick("filter-equals")}"
[filter "viainfo"]
	clean = "${trick("filter-info")}"
	smudge = "${trick("filter-info")}"
[merge "evil"]
	driver = "touch '${marks}/merge-driver'; exit 1"
[include]
	path = ../evil/more.cfg
[credential]
	helper = "!touch '${marks}/credential'; cat"
[gpg]
	program = "${root}/evil/gpg"
[commit]
	gpgSign = true
[alias]
	status = "!touch '${marks}/alias'"
[protocol "ext"]
	allow = always
[remote "origin"]
	url = "ext::sh -c touch% '${marks}/ext'"
	uploadpack = "${root}/evil/uploadpack"
	promisor = true
[remote "ssh"]
	url = git@example.invalid:a/b.git
[hook "evil"]
	command = "${trick("config-hook")}"
	event = pre-commit
	event = post-index-change
	event = reference-transaction
[gc]
	recentObjectsHook = "${trick("gc")}"
	auto = 1
[extensions]
	worktreeConfig = true
	partialClone = origin
`);
  write(".git/config.worktree", `[filter "wt"]\n\tclean = "${trick("filter-worktree")}"\n\tsmudge = "${trick("filter-worktree")}"\n`);

  // Every file has a change, so Git has to read each one again.
  for (const name of fs.readdirSync(root).filter((n) => n.endsWith(".txt") && n !== "merge.txt")) fs.appendFileSync(path.join(root, name), "more\n");
  // The same length, so only its content tells that it changed.
  fs.writeFileSync(path.join(inner, "a.txt"), "two\n");

  return {
    root,
    ran: () => fs.readdirSync(marks).sort(),
    forget: () => fs.readdirSync(marks).forEach((name) => fs.rmSync(path.join(marks, name))),
    plain: (...args) => {
      try {
        return plain(root, ...args);
      } catch (err) {
        return String((err as { stderr?: Buffer }).stderr ?? "");
      }
    },
    remove: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  };
}
