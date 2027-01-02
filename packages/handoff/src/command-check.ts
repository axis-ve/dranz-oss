import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { quoteFor, splitLine, type CommandShell, type ParsedSegment } from "./command-shell.js";
import { findSensitivePath, globCanMatchSensitive, globToRegExp, isInside, onOtherComputer, physicalPath, projectFolder, relativePath, sensitiveFilesIn } from "./path-scope.js";

export interface CommandCheck {
  readOnly: boolean;
  composed: boolean;
  hasRedirects: boolean;
  destructive: boolean;
  /** True when what is deleted or overwritten is the project's own work, and not only a program from the web or a file elsewhere, which a sandbox stops. */
  losesWork: boolean;
  /** True when a command only shows once the line runs, as in `C=push; git $C`, `echo "rm -rf src" | sh` or an alias. */
  hidden: boolean;
  publishes: boolean;
  pushesGit: boolean;
  outside?: string;
  complex?: string;
  sensitive?: string;
  leaks?: string;
  grantPattern?: string;
  recursiveSearch: boolean;
  gitWrite: boolean;
  commands: string[][];
  paths: string[];
  changed: string[];
  removes: string[];
}

const wordSet = (words: string): Set<string> => new Set(words.split(" "));

const POSIX_READ = wordSet(
  "ls pwd cat head tail wc which du tree sort uniq date echo grep egrep fgrep rg find",
);
const GIT_WRITE = wordSet(
  "add am apply branch checkout cherry-pick clean commit config fetch filter-branch gc merge mv notes " +
    "prune pull push rebase reflog remote replace reset restore revert rm stash submodule switch " +
    "symbolic-ref tag update-index update-ref worktree",
);
const DELETES = wordSet(
  "rm grm rimraf rmdir unlink shred srm trash truncate wipefs fdisk sfdisk parted dropdb " +
    "shutdown reboot halt poweroff sudo doas su",
);
const WIN_DELETES = wordSet(
  "del erase rd remove-item ri clear-content clear-recyclebin restart-computer format format-volume cipher",
);
const SHELLS = wordSet("sh bash zsh dash ksh ash mksh fish csh tcsh cmd powershell pwsh wsl");
const KEYWORDS = wordSet(
  "if elif for while until case function eval alias export unset source . trap coproc select repeat " +
    "foreach set declare typeset local readonly noglob nocorrect ! -",
);
const MACHINE_BINS = wordSet(
  "crontab launchctl systemctl defaults reg setx schtasks sc net runas icacls mklink mshta " +
    "regsvr32 start-process saps ii set-executionpolicy register-scheduledtask",
);
const REMOTE_DESTROY = wordSet(
  "docker podman docker-compose kubectl helm terraform tofu pulumi gh glab aws gcloud az heroku " +
    "fly flyctl vercel wrangler firebase netlify supabase prisma redis-cli diskutil stripe",
);
const NET_EXFIL = wordSet(
  "nc netcat sftp sendmail telnet socat ngrok cloudflared localtunnel croc wormhole osascript",
);
const NON_PATH_READ = wordSet("echo pwd date ver");

const DESTROY_VERB =
  /^(?:[\w-]+:)?(?:rm|rmi|rb|remove|delete|destroy|prune|down|uninstall|purge|unpublish|erase\w*|(?:delete|terminate)-[\w-]+|flush(?:all|db))$|^-destroy$|^\w+:reset$/i;
const DB_RESET =
  /^(?:reset|--force-reset|drop|flush|reset_db|db:(?:drop|reset|wipe|purge)|migrate:(?:fresh|reset))$/i;

const PUBLISH_VERBS: Record<string, RegExp> = {
  npm: /^(?:pu(?:b(?:l(?:i(?:sh?)?)?)?)?|dist-tag|deprecate|access|unpublish)$/,
  pnpm: /^(?:publish|unpublish)$/,
  yarn: /^(?:publish|unpublish)$/,
  bun: /^(?:publish|unpublish)$/,
  cargo: /^publish$/,
  gem: /^pu(?:sh?)?$/,
  twine: /^upload$/,
  deno: /^publish$/,
  uv: /^publish$/,
  poetry: /^publish$/,
  sbt: /^publish$/,
  lerna: /^publish$/,
  changeset: /^publish$/,
  vsce: /^publish$/,
  docker: /^(?:--)?push$/,
  podman: /^(?:--)?push$/,
  crane: /^push$/,
  terraform: /^apply$/,
  tofu: /^apply$/,
  pulumi: /^up$/,
  kubectl: /^(?:apply|create|replace|patch|scale|rollout|set)$/,
  helm: /^(?:install|upgrade|rollback|push)$/,
  vercel: /^(?:deploy|--prod)$/,
  fly: /^(?:deploy|secrets)$/,
  flyctl: /^(?:deploy|secrets)$/,
  wrangler: /^(?:deploy|publish|secret)$/,
  netlify: /^deploy$/,
  firebase: /^deploy$/,
  supabase: /^(?:push|deploy)$/,
  gcloud: /^(?:deploy|submit)$/,
  az: /^(?:up|deploy|publish)$/,
  serverless: /^deploy$/,
  fastlane: /^(?:release|deliver|pilot|supply|beta)$/,
  eas: /^submit$/,
  goreleaser: /^release$/,
  mvn: /^deploy$/,
  gradle: /^(?:publish\w*|uploadarchives)$/i,
  gradlew: /^(?:publish\w*|uploadarchives)$/i,
  stripe: /^(?:refunds|charges|payouts|transfers)$/,
};

const SENSITIVE_SUB = new Set<string>([
  ...Object.keys(PUBLISH_VERBS),
  ...REMOTE_DESTROY,
  ...DELETES,
  ...WIN_DELETES,
  "git",
  "find",
  "fd",
  "dd",
  "tar",
  "chmod",
  "mv",
  "rsync",
  "robocopy",
  "xcrun",
  "pod",
  "jj",
  "glab",
  "hub",
]);

const BAD_GIT_CFG =
  /^(?:alias\.|core\.(?:sshcommand|fsmonitor|hookspath|pager|editor|askpass|gitproxy|alternaterefscommand|worktree)|sequence\.editor|pager\.|diff\.|filter\.|credential\.|protocol\.|gpg\.|merge\.|hook\.|gc\.recentobjectshook|remote\.|include\.|includeif\.|lfs\.|trailer\.|uploadpack\.|receive\.)/i;
const LOADER_ENV =
  /^(?:LD_PRELOAD|LD_LIBRARY_PATH|DYLD_INSERT_LIBRARIES|DYLD_LIBRARY_PATH|NODE_OPTIONS|PYTHON(?:PATH|STARTUP|HOME)|RUBYOPT|PERL5?(?:OPT|LIB)|BASH_ENV|ENV|ZDOTDIR|CDPATH|IFS|PROMPT_COMMAND|GIT_(?:SSH|SSH_COMMAND|EXTERNAL_DIFF|DIR|WORK_TREE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG(?:_COUNT|_KEY_\d+|_VALUE_\d+|_PARAMETERS|_GLOBAL|_SYSTEM|_NOSYSTEM)?|EXEC_PATH|PAGER|EDITOR|SEQUENCE_EDITOR|ASKPASS|PROXY_COMMAND|TEMPLATE_DIR|UPLOAD_PACK|RECEIVE_PACK)|RIPGREP_CONFIG_PATH|http_proxy|https_proxy|all_proxy|CURL_HOME|WGETRC|HOME|PWD|PS4)=/i;
const SECRET_LEAK =
  /\b(?:gh\s+auth\s+(?:token|status[^\n]*--show-token)|gcloud\s+auth\s+[^\n]*print-access-token|aws\s+(?:configure\s+(?:get\s+[^\n]*(?:secret|key)|export-credentials)|sts\s+get-session-token|secretsmanager)|az\s+account\s+get-access-token|security\s+(?:find-\w+-password|dump-keychain)|npm\s+(?:token|config\s+get\s+[^\n]*_authToken)|docker-credential-\S+\s+get|git\s+(?:credential\s+fill|config\s+[^\n]*http\.extraheader)|vault\s+kv\s+get|op\s+read|pass\s+show|heroku\s+config|kubectl\s+get\s+secret|gpg\s+--export-secret-keys|sops\s+-d|npm\s+run\s+env(?=\s|$)|pbpaste|history\b|ps\s+[^\n]*e\w*w|(?:ghp|gho|ghs|github_pat|sk|xoxb|AIza)_[A-Za-z0-9_-]{16,})|\/proc\/[^/\s]+\/environ/i;
const SECRET_CODE =
  /\b(?:process(?:\.env(?!\.NODE_ENV\b)|\s*\[\s*["'`]env["'`]\s*\])|os\.environ(?!\s*\[\s*["']HOME["']\s*\])|os\.getenv|ENV\.to_h|getenv\s*\(|ENVIRON\b|jq\s+[^\n]*\benv\b)|[%$]ENV\b|\{\s*env\b[^}]*\}\s*=\s*process\b/;
const SECRET_VAR_IN_NET =
  /\$\{?[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|AUTH|CREDENTIAL|PRIVATE_KEY)[A-Z0-9_]*\}?|@[^\s"']*\.env\b/i;
const NAMES_A_KEY = /\$\{?[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN(?!S)|PASSW(?:OR)?D|PRIVATE_KEY)/;
const LOCALHOST_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;
const CMD_FUSED = /^(del|rd|rmdir|dir|cd|chdir|tree|cmd|xcopy|ipconfig)(?=[\\/]|(?:\.\.))/i;
const SYSTEM_POSIX_BIN = /^(?:\/usr\/local|\/opt\/homebrew|\/usr)?\/bin\/[a-z0-9._-]+$/i;

const SAFE_RG_TYPE = /^(?:ts|tsx|js|jsx|py|rs|go|java|kt|swift|rb|php|c|cpp|h|css|html|md)$/i;
const SAFE_GLOB_EXT =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|rb|php|c|cpp|h|hpp|css|scss|html|md|mdx|svg|txt)$/i;

const baseBin = (word: string): string =>
  path.basename(word.replace(/\\/g, "/")).toLowerCase().replace(/^@/, "").replace(/\.(?:exe|cmd|bat|com|ps1)$/i, "");

/** The home folder at the start of a path, in the words of each shell. */
const HOME_FOLDER = /^(?:~|\$HOME|\$\{HOME(?::?[?-][^}]*)?\}|\$env:USERPROFILE|%USERPROFILE%)(?=[\\/]|$)/i;

const isTempOnly = (token: string): boolean => /^(?:\$TMPDIR\/|\$\{TMPDIR\}\/)/i.test(token) && !token.includes("..");

const isDryRun = (args: string[], allowShortN = true): boolean => {
  const head = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const idx = head.findIndex((x) => x === "--dry-run" || (allowShortN && /^-[fdqxX]*n[fdqxX]*$/.test(x)));
  return (
    idx >= 0 &&
    head[idx + 1] !== "false" &&
    !head.some((x) => /^--(?:no-dry-run|dry(?:-run)?=(?:false|0))$/i.test(x))
  );
};

/** cmd looks in the working folder first, and starts scripts too: `git status` runs a `git.js` that lies there. */
const hasCmdShim = (dir: string, bin: string): boolean =>
  [".com", ".exe", ".bat", ".cmd", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".msc", ...(process.env.PATHEXT ?? "").toLowerCase().split(";")].some(
    (ext) => /^\.\w+$/.test(ext) && fs.existsSync(path.join(dir, bin + ext)),
  );

/** What cmd and PowerShell do themselves, so that no program reads the words anew. */
const OWN_WORDS = {
  cmd: wordSet("dir type echo date ver"),
  powershell: wordSet(
    "echo cat ls pwd dir type sort gl get-location gci get-childitem gc get-content sls select-string test-path " +
      "select-object sort-object format-table where-object measure-object",
  ),
};
/** These belong to Windows, where a switch begins with `/`. */
const TAKES_SLASH = wordSet("dir type date tree find findstr more where fc tasklist");

/**
 * Whether a program on Windows may read its words in another way than they are written here. The tools that come with Git take `/c`
 * for a drive and `@list` for a file with more words, and the `sort` of Windows writes to what follows `/o`. An old program takes
 * some other signs for a slash or a dash as well.
 */
function readsAnew(seg: ParsedSegment, bin: string, shell: "cmd" | "powershell"): boolean {
  if (OWN_WORDS[shell].has(bin) && !/\.\w+$/.test(seg.argv[0]!)) return false;
  return Boolean(seg.splitsAnew) || (bin === "sort" ? seg.argv.some((word) => /[/@\uff0f\uff0d\u2010-\u2015]/.test(word)) : bin !== "git" && !TAKES_SLASH.has(bin) && seg.argv.some((word) => /^[/@]./.test(word)));
}

const hasEntry = (target: string): boolean => {
  if (onOtherComputer(target)) return true; // It counts as there, so that it is asked about.
  try {
    return fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
};

const isGitDir = (dir: string): boolean =>
  onOtherComputer(dir) ||
  fs.existsSync(path.join(dir, ".git")) ||
  (fs.existsSync(path.join(dir, "HEAD")) &&
    fs.existsSync(path.join(dir, "objects")) &&
    fs.existsSync(path.join(dir, "refs")));

const expandBraces = (words: string[]): string[] =>
  words.flatMap((w) => {
    const m = /^([^{]*)\{([^{}]+)\}(.*)$/.exec(w);
    return m ? m[2]!.split(",").map((part) => `${m[1]}${part}${m[3]}`) : [w];
  });

function globMatchesEscape(pattern: string, curCwd: string, inAllowed: (p: string) => boolean, afterSep = false): boolean {
  const norm = pattern.replace(/\\/g, "/");
  if (norm.includes("..") || (!afterSep && norm.includes("**")) || /(?:^|\/)\.\*/.test(norm) || norm.startsWith("/")) {
    return true;
  }
  const dir = path.resolve(curCwd, path.dirname(norm));
  const re = globToRegExp(path.basename(norm));
  try {
    return fs.readdirSync(dir).some((entry) => {
      if (!re.test(entry)) return false;
      return !inAllowed(physicalPath(path.join(dir, entry))) || Boolean(findSensitivePath(`/${entry}`));
    });
  } catch {
    return false;
  }
}

/** Whether a wildcard stands for a file called `--output=x`, which a program takes for an option. `./*` never does. */
function standsForOption(pattern: string, cwd: string): boolean {
  if (/[\\/]/.test(pattern)) return false;
  const re = globToRegExp(pattern);
  try {
    return fs.readdirSync(cwd).some((entry) => entry.startsWith("-") && re.test(entry));
  } catch {
    return false;
  }
}

/** The words of these are names, text or patterns. A command among them is only mentioned. */
const TEXT_ONLY = wordSet(
  "echo printf cat head tail less more man which type whereis where ls wc tree sort uniq grep egrep fgrep rg ag ack sed awk jq " +
    "test [ unset mkdir touch cd pushd git find fd findstr select-string sls tasklist dir type get-childitem gci get-content gc",
);
/** These take the name of a package or a script after such a word, as in `npm install rimraf`. */
const PACKAGE_TOOLS = wordSet("npm pnpm yarn bun brew pip pip3 apt apt-get gem cargo composer");
const TAKES_A_NAME = /^(?:add|i|in|install|ci|info|view|show|why|list|ls|run|run-script|test|t|remove|rm|uninstall|un|update|up|upgrade|search|help|outdated)$/;
/** The text after `-c` is code of another language here. */
const INTERPRETERS = /^(?:python[\d.]*|py|node|deno|ruby|perl|php|lua|gcc|cc|clang|g\+\+)$/;
const NAMES_A_COMMAND = new Set([...SENSITIVE_SUB, ...SHELLS, ...NET_EXFIL, ...MACHINE_BINS, ...wordSet("eval printenv curl wget scp rclone rails rake artisan drizzle-kit python python3 node ruby perl php")]);

/**
 * The commands that are written inside another one, as in `timeout 5 npm publish`, `npx -y vercel deploy` or `flock lock -c "rm -rf x"`.
 * Any program can start another. So every later word that names a program which can delete, publish or send is read as a command
 * from there on, and there is no list of the options of each wrapper that has to be kept.
 */
function commandsInside(bin: string, args: string[], shell: CommandShell): string[] {
  if (TEXT_ONLY.has(bin) || SHELLS.has(bin) || (bin === "command" && /^-[vV]$/.test(args[0] ?? ""))) return [];
  const asLine = (words: string[]) => words.map((word) => quoteFor(word, shell)).join(" ");
  const runs = args.findIndex((word) => /^(?:exec|dlx|x)$/.test(word));
  if (PACKAGE_TOOLS.has(bin) && runs < 0 && TAKES_A_NAME.test(args.find((word) => !word.startsWith("-")) ?? "")) return [];
  const found: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const word = args[at]!;
    const fused = /^(?:-[cSm]|--(?:command|call|split-string)=)(.+)$/s.exec(word)?.[1];
    const script = fused ?? (/^(?:-\w*c|-S|--command|--call|--split-string)$/.test(args[at - 1] ?? "") ? word : undefined);
    // `concurrently "npm run dev" "npm publish"` takes whole commands. What follows an option is more often a title.
    const line = script ?? (/^-/.test(args[at - 1] ?? "") || !NAMES_A_COMMAND.has(baseBin(word.split(/\s/)[0]!)) ? undefined : word);
    if (line && !INTERPRETERS.test(bin) && /\s/.test(line)) found.push([line, ...args.slice(at + 1).map((next) => quoteFor(next, shell))].join(" "));
    const name = baseBin(fused ?? word);
    if (!NAMES_A_COMMAND.has(name) || (shell === "posix" && WIN_DELETES.has(name) && !DELETES.has(name))) continue;
    if (name === "format" && !/^[a-z]:/i.test(args[at + 1] ?? "")) continue;
    found.push(asLine([fused ?? word, ...args.slice(at + 1)]));
    break;
  }
  return found;
}

/**
 * Whether ripgrep only lists files, so that nothing in them is shown. `--files` can also be the value of the flag before it
 * (`-r --files`), or a word after `--`. Only what is surely the flag counts.
 */
function listsFiles(args: string[]): boolean {
  const at = args.indexOf("--files");
  const end = args.indexOf("--");
  if (at < 0 || (end >= 0 && end < at)) return false;
  const before = args[at - 1];
  return before === undefined || !before.startsWith("-") || /^(?:--(?:hidden|follow|null|no-messages|no-config|no-ignore(?:-[a-z]+)?)|-[uLH0.]+)$/.test(before);
}

/** ripgrep leaves hidden files out, unless it is told to look in them or a type or a glob names them. */
const readsHidden = (args: string[]): boolean =>
  args.some((word, at) => {
    const glob = /^-[a-zA-Z]*g$|^--i?glob$/.test(word) ? args[at + 1] : /^(?:-[a-zA-Z]*g|--i?glob=)(.+)$/.exec(word)?.[1];
    return glob !== undefined ? !glob.startsWith("!") : /^-[a-zA-Z]*[utT.]|^--(?:hidden|no-ignore|unrestricted|type)/.test(word);
  });

/** `sh build.sh` starts a file, the same as `./build.sh`. */
function runsScript(args: string[], cwd: string): boolean {
  const at = args.findIndex((word) => !/^-[efux]+$/.test(word));
  if (at < 0 || args[at]!.startsWith("-")) return false;
  const file = path.resolve(cwd, args[at]!);
  return !onOtherComputer(file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

/** The program of a command and its words, without the `NAME=value` in front of it. */
function programOf(argv: string[]): { bin: string; args: string[] } {
  const at = argv.findIndex((word) => !/^[A-Za-z_]\w*\+?=/.test(word));
  return at < 0 ? { bin: "", args: [] } : { bin: baseBin(argv[at]!), args: argv.slice(at + 1) };
}

function readGit(args: string[]) {
  let i = 0;
  let unknownFlag = false;
  const dirs: string[] = [];
  const globals: string[] = [];
  while (i < args.length && args[i]!.startsWith("-")) {
    const a = args[i]!;
    globals.push(a);
    if (a === "-C" && args[i + 1]) {
      dirs.push(args[i + 1]!);
      globals.push(args[++i]!);
    } else if (a.startsWith("-C") && a.length > 2) {
      dirs.push(a.slice(2));
    } else if (/^(?:-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--attr-source)$/.test(a) && args[i + 1]) {
      globals.push(args[++i]!);
    } else if (a.startsWith("-c") && a.length > 2) {
      // `-cfoo=bar` already pushed in `globals`
    } else if (
      /^--(?:git-dir|work-tree|namespace|super-prefix|exec-path|config-env|attr-source|list-cmds)=/.test(a)
    ) {
      // Known `=`-form git global option; dangerous ones checked in `checkCommand`.
    } else if (
      !/^(?:-p|-P|--no-pager|--paginate|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--version|-v|--help|-h)$/.test(a)
    ) {
      unknownFlag = true;
    }
    i++;
  }
  return { sub: args[i] ?? "", subArgs: args.slice(i + 1), globals, dirs, unknownFlag };
}

/** What a pattern stands for in this folder, or nothing when it can't be told. */
function placesBehind(pattern: string, dir: string): string[] | undefined {
  if (pattern.includes("**") || onOtherComputer(path.resolve(dir, pattern))) return undefined;
  try {
    return fs.globSync(pattern, { cwd: dir });
  } catch {
    return undefined;
  }
}

/** The file with keys a pattern stands for. Where the files can't be looked at, a pattern that could mean one counts. */
function keyBehind(pattern: string, dir: string, root: string): string | undefined {
  let could: boolean;
  try {
    could = [pattern, path.posix.basename(pattern)].some((part) => globCanMatchSensitive(globToRegExp(part)));
  } catch {
    could = true;
  }
  if (!could) return undefined;
  const places = placesBehind(pattern, dir);
  if (!places) return pattern;
  return places.find((place) => {
    const full = physicalPath(place, dir);
    return findSensitivePath(`/${path.basename(place)}`) ?? findSensitivePath(isInside(full, root) ? `/${relativePath(root, full)}` : full);
  });
}

function isDestructive(
  bin: string,
  rawArgs: string[],
  shell: CommandShell,
  git?: ReturnType<typeof readGit>,
  gitCwd = "",
): boolean {
  const args = expandBraces(rawArgs);
  if (git) {
    const sub = git.sub;
    const subs = expandBraces([sub]);
    const subArgs = expandBraces(git.subArgs);
    const sep = subArgs.indexOf("--");
    const opts = sep === -1 ? subArgs : subArgs.slice(0, sep);
    const ops = opts.filter((a) => !a.startsWith("-"));
    const has = (re: RegExp) => opts.some((a) => re.test(a));

    if (subs.some((s) => ["update-ref", "prune", "filter-branch", "filter-repo", "checkout-index", "read-tree"].includes(s))) {
      return true;
    }
    if (subs.includes("reset") && (has(/^--(?:ha\w*|me\w*|k\w*)$/i) || subs.some((s) => /^--ha\w*$/i.test(s)))) {
      return true;
    }
    if (subs.includes("clean") && !isDryRun(opts)) return true;
    if (sub === "restore" && (!opts.some((a) => /^(-q?S|--staged)$/.test(a)) || has(/^(?:-[a-zA-Z]*W|--worktree)$/))) {
      return true;
    }
    if (
      sub === "checkout" &&
      (sep !== -1 ||
        has(/^-(?:f|B|p)|^--(?:force|patch|ours|theirs|merge)/) ||
        (!has(/^-(?:b|t)|^--(?:orphan|track)/) &&
          (ops.includes(".") ||
            ops.length > 1 ||
            ops.some((o) => /[/:\\]/.test(o) || (gitCwd !== "" && hasEntry(path.resolve(gitCwd, o)))))))
    ) {
      return true;
    }
    if (sub === "switch" && has(/^-(?:f|C)|^--(?:force|discard-changes)/)) return true;
    if (sub === "branch" && has(/^-(?:d|D|M|C|f)|^--(?:delete|force)/)) return true;
    if (sub === "tag" && has(/^-(?:d|f)|^--(?:delete|force)/)) return true;
    if (sub === "push" && (has(/^-(?:f|d)|^--(?:force|delete|mirror|prune)/) || ops.some((o) => /^[+:]/.test(o)))) return true;
    if (sub === "stash" && ["drop", "clear"].includes(ops[0] ?? "")) return true;
    if (sub === "rm" && !opts.includes("--cached")) return true;
    if (["merge", "rebase", "cherry-pick", "revert", "am"].includes(sub) && has(/^--(?:abort|skip)$/)) return true;
    if (sub === "rebase" && has(/^-x$|^--exec/)) return true;
    if (["worktree", "remote"].includes(sub) && ["remove", "rm", "prune"].includes(ops[0] ?? "")) return true;
    if (sub === "reflog" && ["expire", "delete"].includes(ops[0] ?? "")) return true;
    if (sub === "gc" && has(/^--prune/)) return true;
    return sub === "submodule" && (ops[0] === "deinit" || ops[0] === "foreach" || (ops[0] === "update" && has(/^-f|--force/)));
  }

  if (DELETES.has(bin) || (shell !== "posix" && WIN_DELETES.has(bin))) {
    const targets = args.filter((a) => !a.startsWith("-"));
    return !((bin === "rm" || bin === "unlink") && targets.length > 0 && targets.every(isTempOnly));
  }
  if (
    bin.startsWith("mkfs") ||
    (bin === "chmod" && args.includes("777")) ||
    (bin === "dd" && args.some((a) => a.startsWith("of=") && a !== "of=/dev/null")) ||
    (bin === "tar" && args.includes("--remove-files")) ||
    (bin === "mv" && args.at(-1) === "/dev/null")
  ) {
    return true;
  }
  if (
    (bin === "find" || bin === "fd") &&
    args.some(
      (a, idx) =>
        a === "-delete" ||
        (/^-(?:exec|execdir|ok|okdir|x|X)$|^--exec(?:-batch)?$/.test(a) && !POSIX_READ.has(baseBin(args[idx + 1] ?? ""))),
    )
  ) {
    return true;
  }
  if (bin === "rsync" && args.some((a) => /^--(?:del|remove-source-files)/.test(a))) return true;
  if (bin === "robocopy" && args.some((a) => /^\/(?:mir|move|purge)$/i.test(a))) return true;
  if (
    ["drizzle-kit", "prisma", "supabase", "rails", "rake", "artisan", "npm", "pnpm", "yarn", "bun", "npx", "bunx"].includes(bin) &&
    (args.includes("unpublish") ||
      ((bin === "drizzle-kit" || args.includes("drizzle-kit")) && args.some((a) => /^(?:push|drop)(?::.*)?$/i.test(a))) ||
      ((bin === "prisma" || args.includes("prisma")) &&
        ((args.includes("migrate") && args.includes("deploy")) || args.some((a) => DB_RESET.test(a)))) ||
      (["supabase", "rails", "rake", "artisan"].includes(bin) && args.some((a) => DB_RESET.test(a))))
  ) {
    return true;
  }
  if ((bin.startsWith("python") || bin === "php") && args.some((a) => /(?:manage\.py|artisan)$/.test(a)) && args.some((a) => DB_RESET.test(a))) {
    return true;
  }
  return REMOTE_DESTROY.has(bin) && args.some((a) => DESTROY_VERB.test(a));
}

function isPublish(bin: string, rawArgs: string[], git?: ReturnType<typeof readGit>): { publishes: boolean; pushesGit: boolean } {
  const args = expandBraces(rawArgs);
  if (git) {
    if (git.sub === "send-email" || (["lfs", "subtree"].includes(git.sub) && git.subArgs.includes("push"))) {
      return { publishes: true, pushesGit: false };
    }
    return { publishes: false, pushesGit: git.sub === "push" && !isDryRun(git.subArgs) };
  }
  if (
    /^(?:ansible-playbook|altool|notarytool|publish-(?:module|script|psresource))$/.test(bin) ||
    (bin === "xcrun" && args.some((a) => a === "altool" || a === "notarytool")) ||
    (bin === "pod" && args[0] === "trunk" && args.includes("push")) ||
    (bin === "jj" && args[0] === "git" && args.includes("push"))
  ) {
    return { publishes: true, pushesGit: false };
  }
  if (["gh", "glab", "hub"].includes(bin)) {
    const [s1, s2] = args.filter((a) => !a.startsWith("-"));
    const mutatingApi =
      s1 === "api" &&
      args.some(
        (a, idx) =>
          (/^(?:-X|--method)$/.test(a) && /^(?:POST|PUT|PATCH|DELETE)$/i.test(args[idx + 1] ?? "")) ||
          /^(?:-X|--method=)(?:POST|PUT|PATCH|DELETE)$/i.test(a),
      );
    if (
      s1 === "release" ||
      (["issue", "gist", "repo"].includes(s1 ?? "") && s2 === "create") ||
      ((s1 === "secret" || s1 === "variable") && s2 === "set") ||
      ((s1 === "pr" || s1 === "mr") && ["create", "merge", "comment"].includes(s2 ?? "")) ||
      mutatingApi
    ) {
      return { publishes: true, pushesGit: false };
    }
  }
  const verb = Object.hasOwn(PUBLISH_VERBS, bin) ? PUBLISH_VERBS[bin] : undefined;
  const matchesPublishVerb =
    Boolean(verb && args.some((a) => verb.test(a) || (/[*?\[]/.test(a) && globToRegExp(a).test("publish")))) &&
    !(isDryRun(args, bin === "cargo") && ["npm", "pnpm", "bun", "cargo"].includes(bin));
  const npmRunPublish = ["npm", "pnpm", "yarn", "bun"].includes(bin) && args[0] === "run" && args[1] === "publish";
  return { publishes: matchesPublishVerb || npmRunPublish, pushesGit: false };
}

/** What a line with a hidden command could do, going by every word in it, in any order. The `-n` of another command makes no dry run. */
function couldDo(line: string, shell: CommandShell): { destroys: boolean; publishes: boolean; pushesGit: boolean } {
  const words = [...new Set(line.split(/[^\w./@+-]+/).flatMap((word) => [word, word.replace(/^-+/, "")]))].filter((word) => word && !/^-(?:-dry|[a-zA-Z]*n)/.test(word));
  const subs = words.filter((word) => GIT_WRITE.has(word) || /^(?:lfs|subtree|send-email|read-tree|checkout-index|filter-repo)$/.test(word));
  const found = { destroys: false, publishes: false, pushesGit: false };
  for (const bin of new Set(words.map(baseBin))) {
    if (bin !== "git" && !DELETES.has(bin) && !Object.hasOwn(PUBLISH_VERBS, bin)) continue;
    for (const git of bin === "git" ? subs.map((sub) => ({ sub, subArgs: words, globals: [], dirs: [], unknownFlag: false })) : [undefined]) {
      const pub = isPublish(bin, words, git);
      found.publishes ||= pub.publishes;
      found.pushesGit ||= pub.pushesGit;
      found.destroys ||= isDestructive(bin, words, shell, git);
    }
  }
  return found;
}

/** True ONLY for safe source-code file globs (e.g. `*.ts`, `*.{ts,tsx}`), never credential globs. */
function isSafeCodeGlob(rawGlob: string): boolean {
  if (!rawGlob || rawGlob.startsWith("/") || rawGlob.includes("..")) return false;
  if (findSensitivePath(`/${rawGlob}`) || findSensitivePath(rawGlob)) return false;
  const expanded = expandBraces([rawGlob]);
  if (expanded.length === 0 || expanded.length > 16) return false;
  return expanded.every(
    (v) =>
      !v.includes("{") &&
      SAFE_GLOB_EXT.test(v) &&
      !findSensitivePath(`/${v}`) &&
      !globCanMatchSensitive(globToRegExp(v)),
  );
}

/** Checks that every flag before `--` is on a strict per-command allowlist. Unknown flags fail closed. */
function flagsAllowed(args: string[], boolRe: RegExp, argRe?: RegExp, valCheck?: (flag: string, val: string) => boolean): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") return true;
    if (!a.startsWith("-") || a === "-") continue;
    if (boolRe.test(a)) continue;
    if (argRe?.test(a)) {
      const val = args[i + 1];
      if (val === undefined) return false;
      if (valCheck && !valCheck(a, val)) return false;
      i++;
      continue;
    }
    const eq = a.indexOf("=");
    if (eq > 0 && argRe?.test(a.slice(0, eq))) {
      const flag = a.slice(0, eq);
      const val = a.slice(eq + 1);
      if (valCheck && !valCheck(flag, val)) return false;
      continue;
    }
    return false;
  }
  return true;
}

const GIT_READ_FLAGS: Record<string, { bool: RegExp; arg?: RegExp }> = {
  status: {
    bool: /^-(?:[sbuvz]+|-(?:short|branch|porcelain(?:=.*)?|untracked-files(?:=.*)?|ignored(?:=.*)?|ahead-behind|no-ahead-behind|renames|no-renames|long|verbose))$/,
  },
  diff: {
    bool: /^-(?:[pUwWbBMCsS0-9]+|U\d+|C\d*|M\d*|-(?:cached|staged|stat|numstat|shortstat|name-only|name-status|summary|patch|no-patch|color(?:=.*)?|no-color|word-diff(?:=.*)?|color-words(?:=.*)?|ignore-space-change|ignore-all-space|unified(?:=.*)?|abbrev(?:=.*)?|check|quiet|exit-code))$/,
  },
  log: {
    bool: /^-(?:[pnsv0-9]+|-(?:oneline|stat|numstat|shortstat|name-only|name-status|patch|no-patch|graph|decorate(?:=.*)?|all|branches|tags|remotes|first-parent|merges|no-merges|reverse|abbrev-commit|color(?:=.*)?|no-color|follow))$/,
    arg: /^-(?:n|S|G|-(?:max-count|skip|since|after|until|before|author|grep|format|pretty|date))$/,
  },
  show: {
    bool: /^-(?:[ps0-9]+|-(?:stat|numstat|shortstat|name-only|name-status|patch|no-patch|oneline|color(?:=.*)?|no-color|quiet))$/,
    arg: /^--(?:format|pretty)$/,
  },
  branch: {
    bool: /^-(?:[larvi]+|-(?:list|all|remotes|verbose|show-current|color(?:=.*)?|no-color|sort(?:=.*)?|merged(?:=.*)?|no-merged(?:=.*)?|contains(?:=.*)?|no-contains(?:=.*)?|points-at(?:=.*)?|format(?:=.*)?|abbrev(?:=.*)?|no-abbrev|column(?:=.*)?|no-column|ignore-case))$/,
  },
  "rev-parse": {
    bool: /^--(?:abbrev-ref|short(?:=.*)?|verify|show-toplevel|git-dir|is-inside-work-tree|symbolic-full-name|quiet)$/,
  },
  "ls-files": {
    bool: /^-(?:[cdoimksuvz]+|-(?:cached|deleted|others|ignored|stage|unmerged|modified|exclude-standard|full-name))$/,
  },
  blame: {
    bool: /^-(?:[lfnsepwMCT]+|-(?:line-porcelain|porcelain|show-email|show-name|show-number|date(?:=.*)?))$/,
    arg: /^-L$/,
  },
  describe: {
    bool: /^--(?:tags|always|dirty(?:=.*)?|abbrev(?:=.*)?|long|exact-match|match(?:=.*)?)$/,
  },
  "merge-base": {
    bool: /^--(?:is-ancestor|all|octopus)$/,
  },
};

function isExactGitRead(git: ReturnType<typeof readGit>, curCwd: string, root: string): boolean {
  if (git.unknownFlag) return false;
  for (const g of git.globals) {
    if (!/^(-C|--no-pager|-P|--no-optional-locks|--literal-pathspecs)$/.test(g) && !git.dirs.includes(g)) {
      return false;
    }
  }
  for (const dir of git.dirs) {
    const resolved = physicalPath(dir, curCwd);
    if (resolved !== root && isGitDir(resolved)) return false;
  }
  if (git.sub === "stash") {
    return git.subArgs.length === 1 && git.subArgs[0] === "list";
  }
  if (git.sub === "branch") {
    return git.subArgs.every((a) => GIT_READ_FLAGS.branch!.bool.test(a));
  }
  const spec = Object.hasOwn(GIT_READ_FLAGS, git.sub) ? GIT_READ_FLAGS[git.sub] : undefined;
  if (!spec) return false;
  if (!flagsAllowed(git.subArgs, spec.bool, spec.arg)) return false;
  if (git.sub === "show" && git.subArgs.some((a) => /^[0-9a-f]{7,64}$/i.test(a) || a.includes("^{"))) {
    return false;
  }
  return true;
}

/**
 * Strict allowlist for "Ask first" read-only commands.
 * Only a short, exact list of read commands with explicit safe flags runs without asking;
 * any unrecognized flag or syntax fails closed and asks without trying to interpret it.
 */
function isExactRead(
  seg: ParsedSegment,
  shell: CommandShell,
  curCwd: string,
  root: string,
  git?: ReturnType<typeof readGit>,
): boolean {
  if (seg.redirects.length > 0 || seg.argv.length === 0) return false;
  if (seg.argv.some((w) => /^[A-Za-z_]\w*\+?=/.test(w))) return false;

  const rawBin = seg.argv[0]!;
  const bin = baseBin(rawBin);
  const args = seg.argv.slice(1);

  if (/[\\/]/.test(rawBin) && !(shell === "posix" && SYSTEM_POSIX_BIN.test(rawBin) && !isInside(physicalPath(rawBin), root))) {
    return false;
  }
  if (shell === "cmd" && hasCmdShim(curCwd, bin)) return false;
  if (shell !== "posix" && readsAnew(seg, bin, shell)) return false;

  if (["node", "npm", "git", "python", "python3"].includes(bin) && args.length === 1 && /^-(?:v|V|-version)$/.test(args[0]!)) {
    return true;
  }
  if (git) return isExactGitRead(git, curCwd, root);

  // Strict allowlists shared across POSIX and Windows shells (prevents `rg --pre` / `ls -L` bypasses on cmd/PowerShell).
  switch (bin) {
    case "pwd":
      return args.length === 0;
    case "which":
      return args.length > 0 && args.every((a) => !a.startsWith("-"));
    case "echo":
      return shell !== "posix" || args.every((a, idx) => idx > 0 || a === "-n" || !a.startsWith("-"));
    case "date":
      if (shell === "cmd") return args.every((a) => /^\/t$/i.test(a)); // It sets the clock to anything else.
      return args.every((a) => a === "-u" || a.startsWith("+") || (shell !== "posix" && /^\/t$/i.test(a)));
    case "ls":
      return flagsAllowed(args, /^-(?:[aAbBcCdDfFgGhHiIklmnNopqQrRsStTuUvVxX1]+|-(?:all|almost-all|human-readable|classify|color(?:=.*)?|group-directories-first))$/);
    case "cat":
      if (
        shell === "powershell" &&
        seg.before === "|" &&
        !args.some((a) => !a.startsWith("-")) &&
        !args.some((a) => /^-(?:path|literalpath)(?::|$)/i.test(a))
      ) {
        return false;
      }
      return flagsAllowed(args, /^-(?:[nbetsvET]+|-number)$/);
    case "head":
    case "tail":
      return flagsAllowed(args, /^-(?:\d+|[qv]+)$/, /^-(?:[nc]|-(?:lines|bytes))$/, (_f, v) => /^[+-]?\d+$/.test(v));
    case "wc":
      return flagsAllowed(args, /^-(?:[lwcLm]+|-(?:lines|words|bytes|chars))$/);
    case "du":
      return flagsAllowed(args, /^-(?:[shkmgad0]+|-(?:summarize|human-readable))$/, /^-(?:d|-max-depth)$/, (_f, v) => /^\d+$/.test(v));
    case "tree":
      if (shell === "cmd") return args.every((a) => !a.startsWith("-") && (!a.startsWith("/") || /^\/[fa]$/i.test(a)));
      return flagsAllowed(args, /^-(?:[adfFhinpsu]+|-(?:dirsfirst|noreport))$/, /^-(?:L|I|P)$/, (f, v) => (f === "-L" ? /^\d+$/.test(v) : !v.includes("..")));
    case "sed":
      // Only `sed -n 10,20p file`, which prints those lines.
      return args[0] === "-n" && /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/.test(args[1] ?? "") && args.slice(2).every((a) => !a.startsWith("-"));
    case "sort":
      return flagsAllowed(args, /^-(?:[bdfghikMnruVz]+|-(?:reverse|numeric-sort|unique|ignore-case|version-sort))$/, /^-(?:[kt]|-(?:key|field-separator))$/);
    case "uniq": {
      if (!flagsAllowed(args, /^-(?:[cdiu]+|-(?:count|repeated|unique|ignore-case))$/)) return false;
      // Count EVERY argument after `--` as an operand (even `-out.txt`) so `uniq -- in -out` asks.
      let afterSep = false;
      let operands = 0;
      for (const a of args) {
        if (!afterSep && a === "--") {
          afterSep = true;
          continue;
        }
        if (afterSep || a === "-" || !a.startsWith("-")) operands++;
      }
      // It writes to the second one, and a wildcard can stand for two.
      return operands <= 1 && !args.some((a) => /[*?[]/.test(a));
    }
    case "find": {
      if (shell === "cmd") return args.every((a) => !a.startsWith("-") && (!a.startsWith("/") || /^\/[vcino]$/i.test(a)));
      // BSD/GNU `find` continues parsing primaries (`-exec`, `-fprint`, `-follow`) AFTER `--`;
      // never short-circuit on `--`, and allow ONLY strict read-only primaries.
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === "--") return false;
        if (!a.startsWith("-") || a === "-") continue;
        if (/^-(?:not|and|a|or|o|print|print0|prune|empty|P|xdev|mount|depth)$/.test(a)) continue;
        if (/^-(?:name|iname|path|ipath|wholename|iwholename|type|maxdepth|mindepth|size|mtime|mmin|newer)$/.test(a)) {
          const val = args[++i];
          if (val === undefined) return false;
          if ((a === "-maxdepth" || a === "-mindepth") && !/^\d+$/.test(val)) return false;
          continue;
        }
        return false;
      }
      return true;
    }
    case "rg":
      return flagsAllowed(
        args,
        /^-(?:[nliwcFqvoshS]+|-(?:line-number|ignore-case|smart-case|fixed-strings|word-regexp|files-with-matches|files|count|stats|json|vimgrep|color(?:=.*)?|no-heading|with-filename|no-filename|sort(?:=.*)?))$/,
        /^-(?:[ABCmetg]|-(?:max-count|context|after-context|before-context|regexp|type|glob|iglob))$/,
        (flag, val) => {
          if (/^-(?:[ABCm]|-(?:max-count|context|after-context|before-context))$/.test(flag)) return /^\d+$/.test(val);
          if (flag === "-t" || flag === "--type") return SAFE_RG_TYPE.test(val);
          if (flag === "-g" || flag === "--glob" || flag === "--iglob") return val.startsWith("!") || isSafeCodeGlob(val);
          return true;
        },
      );
    case "grep":
    case "egrep":
    case "fgrep":
      return flagsAllowed(
        args,
        /^-(?:[rnlivwcoqFHEB]+|-(?:line-number|ignore-case|fixed-strings|extended-regexp|files-with-matches|count|color(?:=.*)?|recursive))$/,
        /^-(?:[ABCme]|-(?:max-count|context|after-context|before-context|regexp|include|exclude|exclude-dir))$/,
        (flag, val) => {
          if (/^-(?:[ABCm]|-(?:max-count|context|after-context|before-context))$/.test(flag)) return /^\d+$/.test(val);
          if (flag === "--include") return isSafeCodeGlob(val);
          return true;
        },
      );
    default:
      if (shell !== "posix") {
        // Strict per-command allowlists for Windows/PowerShell reads (never blanket `WIN_READ.has(bin)`).
        const hasExplicitPositionalPath = args.some((a, idx) => {
          if (a.startsWith("-") || (shell === "cmd" && a.startsWith("/"))) return false;
          const prev = idx > 0 ? args[idx - 1]! : "";
          if (/^-(?:TotalCount|Head|First|Tail|Last|Encoding|ReadCount|Pattern|Context|Depth|Filter|Include|Exclude|PathType|Property)$/i.test(prev)) {
            return false;
          }
          return true;
        });
        switch (bin) {
          case "ver":
          case "get-location":
          case "gl":
            return args.length === 0;
          case "dir":
            return args.every(
              (a) =>
                !a.startsWith("-") &&
                (!a.startsWith("/") || /^\/(?:b|s|w|p|q|n|d|l|o(?::[\w-]+)?|a(?::[\w-]+)?|t(?::[acw])?)$/i.test(a)),
            );
          case "type":
            if (
              shell === "powershell" &&
              seg.before === "|" &&
              !hasExplicitPositionalPath &&
              !args.some((a) => /^-(?:path|literalpath)(?::|$)/i.test(a))
            ) {
              return false;
            }
            return args.length > 0 && args.every((a) => !a.startsWith("-") && !a.startsWith("/"));
          case "more":
            return args.every((a) => !a.startsWith("-") && (!a.startsWith("/") || /^\/(?:e|c|p|s)$/i.test(a)));
          case "where":
            return args.length > 0 && args.every((a) => !a.startsWith("-") && (!a.startsWith("/") || /^\/(?:q|t)$/i.test(a)));
          case "findstr":
            return args.every(
              (a) =>
                !a.startsWith("-") &&
                (!a.startsWith("/") || /^\/(?:[nsirlbevxmo]|c:.*)$/i.test(a)),
            );
          case "fc":
            return args.length >= 2 && args.every((a) => !a.startsWith("-") && (!a.startsWith("/") || /^\/[abclnuw]$/i.test(a)));
          case "tasklist":
            return args.every((a) => !a.startsWith("-") && (!a.startsWith("/") || /^\/(?:nh|v|fo|fi)$/i.test(a)));
          case "get-childitem":
          case "gci":
            return flagsAllowed(
              args,
              /^-(?:r|recurse|force|hidden|name|file|directory)$/i,
              /^-(?:path|literalpath|filter|include|exclude|depth)$/i,
            );
          case "get-content":
          case "gc":
            if (seg.before === "|" && !hasExplicitPositionalPath && !args.some((a) => /^-(?:path|literalpath)(?::|$)/i.test(a))) {
              return false;
            }
            return flagsAllowed(
              args,
              /^-(?:raw)$/i,
              /^-(?:path|literalpath|totalcount|head|first|tail|last|encoding|readcount)$/i,
            );
          case "select-string":
          case "sls":
            if (seg.before === "|" && !hasExplicitPositionalPath && !args.some((a) => /^-(?:path|literalpath)(?::|$)/i.test(a))) {
              return false;
            }
            return flagsAllowed(
              args,
              /^-(?:simplematch|casesensitive|quiet|list|allmatches|notmatch)$/i,
              /^-(?:path|literalpath|pattern|context)$/i,
            );
          case "test-path":
            return flagsAllowed(args, /^-(?:isvalid)$/i, /^-(?:path|literalpath|pathtype)$/i);
          case "select-object":
          case "sort-object":
          case "format-table":
          case "where-object":
          case "measure-object":
            return flagsAllowed(
              args,
              /^-(?:descending|unique|autosize|wrap|line|word|character|sum|average|maximum|minimum)$/i,
              /^-(?:first|last|skip|property|like|eq|ne|gt|lt|match|notmatch|contains)$/i,
            );
          default:
            return false;
        }
      }
      return false;
  }
}

/** Pure static command check. Zero subprocesses; strict allowlist in Ask first; fail-closed on unknown syntax. */
export function checkCommand(
  command: string,
  projectPath: string,
  cwd: string | undefined,
  shell: CommandShell,
  extraRoots: readonly string[] = [],
): CommandCheck {
  const root = projectFolder(projectPath);
  const allowedRoots = [root, ...extraRoots.map((d) => physicalPath(d))];
  const inAllowed = (p: string) => allowedRoots.some((r) => isInside(p, r));
  let curCwd = physicalPath(path.resolve(root, cwd ?? root));
  let hadCd = false;
  const parsed = splitLine(command, shell);

  const out: CommandCheck = {
    readOnly: false,
    composed: parsed.composed,
    hasRedirects: parsed.segments.some((s) => s.redirects.length > 0),
    destructive: false,
    losesWork: false,
    hidden: parsed.unparsedSub,
    publishes: false,
    pushesGit: false,
    recursiveSearch: false,
    gitWrite: false,
    commands: [],
    paths: [],
    changed: [],
    removes: [],
  };

  if (parsed.unclosed) out.complex ??= "Command has an unclosed quote.";
  if (parsed.hasPsProvider) out.outside ??= "Names a PowerShell provider path outside this folder.";
  if (parsed.unparsedSub) out.outside ??= "This command could not be read, so nothing about it is known.";
  if (parsed.hasSub || parsed.hasComplex || parsed.hasVar) {
    out.complex ??= "Uses shell syntax that requires the sandbox wall or explicit approval.";
  }
  const dropsData = /\b(?:drop\s+(?:table|database)|truncate\s+table|\.dropDatabase\s*\()|\.Delete\s*\(/i.test(command);
  if (dropsData) out.losesWork = true;
  if (
    dropsData ||
    /\b(?:curl|wget|iwr|irm|invoke-webrequest)\b[^|\n]*\|\s*(?:\S*\/)?(?:sh|bash|zsh|node|python[\d.]*|cmd|powershell|pwsh|iex)\b/i.test(command) ||
    (shell === "powershell" && /\b(?:iex|invoke-expression)\b/i.test(command))
  ) {
    out.destructive = true;
  }
  if (SECRET_LEAK.test(command)) out.leaks ??= "Reads environment secrets or saved credentials.";

  let allRead =
    parsed.segments.length > 0 &&
    !parsed.unclosed &&
    !parsed.hasSub &&
    !parsed.hasVar &&
    !parsed.hasComplex &&
    !parsed.hasPsProvider &&
    // One read after another is a read. After `||` it is not known which of them runs.
    parsed.segments.every((s, idx) => idx === 0 || s.before === "|" || s.before === "&&" || (s.before === ";" && shell !== "cmd") || (s.before === "&" && shell === "cmd"));

  const mergeInner = (inner: CommandCheck) => {
    out.destructive ||= inner.destructive;
    out.losesWork ||= inner.losesWork;
    out.hidden ||= inner.hidden;
    out.publishes ||= inner.publishes;
    out.pushesGit ||= inner.pushesGit;
    out.gitWrite ||= inner.gitWrite;
    out.recursiveSearch ||= inner.recursiveSearch;
    if (!inner.readOnly) allRead = false;
    out.complex ??= inner.complex;
    out.outside ??= inner.outside;
    out.sensitive ??= inner.sensitive;
    out.leaks ??= inner.leaks;
    out.paths.push(...inner.paths);
    out.changed.push(...inner.changed);
    out.removes.push(...inner.removes);
  };
  for (const sub of parsed.nested) mergeInner(checkCommand(sub, projectPath, curCwd, shell, extraRoots));

  const resolveTok = (raw: string, isWrite: boolean, baseDir = curCwd, afterSep = false) => {
    if (
      !raw ||
      raw === "-" ||
      /^(?:\/dev\/(?:null|stdout|stderr)|nul|\$null)$/i.test(raw) ||
      (shell === "cmd" && /^\/(?:[a-z](?::[^\s]*)?|c:.*)$/i.test(raw)) ||
      (/^[a-z][\w+.-]*:\/\//i.test(raw) && !/^file:/i.test(raw))
    ) {
      return;
    }
    if (/^file:/i.test(raw)) {
      out.outside ??= "Opens a file by file:// URI.";
      return;
    }
    if (shell !== "posix" && (/^\\|^\/\//.test(raw) || /^[a-z]:/i.test(raw) || /~\d+\./i.test(raw))) {
      out.outside ??= `Reaches outside this folder: ${raw}.`;
      out.paths.push(raw);
      return;
    }
    const expanded = raw.replace(HOME_FOLDER, () => os.homedir());
    if (expanded.startsWith("~")) {
      out.outside ??= `Cannot tell which folder ${raw} is.`;
      return;
    }
    const stripped = expanded.replace(/^:\([^)]*\)/, "");
    const norm = shell !== "posix" ? stripped.replace(/::[^/\\]*$/, "").replace(/\\/g, "/").replace(/\s+\//g, "/") : stripped;
    if (/[*?\[]/.test(norm)) {
      out.sensitive ??= keyBehind(norm, baseDir, root);
      if (globMatchesEscape(norm, baseDir, inAllowed, afterSep)) {
        out.outside ??= `Glob may reach outside this folder: ${raw}.`;
      }
    }
    const abs = path.isAbsolute(norm) ? physicalPath(norm) : physicalPath(norm, baseDir);
    out.paths.push(abs);
    if (isWrite) out.changed.push(abs);
    if (!inAllowed(abs)) out.outside ??= `Reaches outside this folder: ${raw}.`;
    out.sensitive ??= findSensitivePath(isInside(abs, root) ? `/${relativePath(root, abs)}` : abs) ?? findSensitivePath(raw);
  };

  const nonReadSegs: ParsedSegment[] = [];

  for (const seg of parsed.segments) {
    for (const redir of seg.redirects) resolveTok(redir, true);
    if (seg.redirects.length > 0) allRead = false;
    if (seg.argv.length === 0) continue;

    const fused = shell === "cmd" ? CMD_FUSED.exec(seg.argv[0]!)?.[1] : undefined;
    const segArgv = fused ? [fused, seg.argv[0]!.slice(fused.length), ...seg.argv.slice(1)] : seg.argv;
    out.commands.push(segArgv);

    if (segArgv.some((w) => LOADER_ENV.test(w))) out.outside ??= "Sets a loader, proxy, or Git environment variable.";
    if (segArgv.some((w) => /^GIT_CONFIG_/i.test(w))) out.hidden = true; // It can hold an alias.
    if (KEYWORDS.has(segArgv[0]!.toLowerCase())) {
      out.complex ??= `Uses shell keyword "${segArgv[0]}".`;
      allRead = false;
    }

    const { bin, args } = programOf(segArgv);
    if (!bin) {
      allRead = false;
      continue;
    }
    out.commands.push([bin, ...args]);

    const rawExec = segArgv.find((w) => !/^[A-Za-z_]\w*\+?=/.test(w)) ?? "";
    const stripPwd = (w: string) => w.replace(/\$(?:PWD|\{PWD\})(?=[/:]|$)/g, "");
    const hasVarArg =
      SENSITIVE_SUB.has(bin) &&
      args.some((a, idx) => !(bin === "git" && idx > 0 && /^(?:-m|--message)$/.test(args[idx - 1]!)) && /[$`]/.test(stripPwd(a)));
    if (/[$`*?[\]{}]/.test(stripPwd(rawExec)) || hasVarArg) {
      out.outside ??= "Uses a variable or expansion as a command or subcommand.";
    }
    const program = path.posix.basename(rawExec);
    if (/^[=!]|[$`*?[\]{}]/.test(program)) out.hidden = true;
    // `python -c "os.system('git push')"` and `source <(echo git push)`
    if (/^(?:python[\d.]*|py|node|deno|ruby|perl|php|[gm]?awk)$/.test(bin) && args.some((a) => /\b(?:system|popen|subprocess|exec\w*|spawn\w*)\b/.test(a))) out.hidden = true;
    if (/^(?:source|\.)$/.test(bin) && /<\(/.test(command)) out.hidden = true;
    if (/[*?[]/.test(program) && [...DELETES].some((name) => globToRegExp(program).test(name))) out.destructive = out.losesWork = true; // `/bin/r[m] src`
    // `git $C` can be a push, and `npm $V` a publish.
    const verb = bin === "git" ? readGit(args).sub : Object.hasOwn(PUBLISH_VERBS, bin) ? args.find((a) => !a.startsWith("-")) : undefined;
    if (/[$`]/.test(verb ?? "")) {
      out.hidden = true;
      // `git $AUTHOR commit` is a commit.
      if (bin === "git") out.pushesGit ||= !args.some((a) => a !== "push" && (GIT_WRITE.has(a) || Object.hasOwn(GIT_READ_FLAGS, a)));
      else out.publishes = true;
    }
    if (bin === "xargs" && (args.at(-1) === "git" || Object.hasOwn(PUBLISH_VERBS, args.at(-1) ?? ""))) out.hidden = true;
    if (
      rawExec.includes("/") &&
      !/^\/(?:bin|usr\/bin|usr\/local\/bin|opt\/homebrew\/bin)\//.test(rawExec) &&
      !inAllowed(physicalPath(rawExec, curCwd))
    ) {
      out.outside ??= `Runs a program outside this folder: ${rawExec}.`;
    }

    const git = bin === "git" ? readGit(args) : undefined;
    const gitCwd = git?.dirs.length ? physicalPath(git.dirs.at(-1)!.replace(/\\/g, "/"), curCwd) : curCwd;
    if (git) {
      for (const dir of git.dirs) resolveTok(dir, false);
      if (git.sub) out.commands.push(["git", git.sub, ...git.subArgs]);
      if (
        git.unknownFlag ||
        git.globals.some((g) => /^--exec-path(?:=|$)/i.test(g) || BAD_GIT_CFG.test(g.replace(/^(?:-c|--config-env=)/i, ""))) ||
        (git.sub === "config" && git.subArgs.some((a) => a === "--global" || a === "--system")) ||
        git.subArgs.some((a) => /^--(?:upload-pack|receive-pack|ext-diff|textconv)(?:=|$)/.test(a)) ||
        // Against nothing is how a new file is shown. The other place is looked at like any other.
        (git.subArgs.includes("--no-index") && !git.subArgs.includes("/dev/null"))
      ) {
        out.outside ??= "Runs outside this folder via Git options.";
        if (git.globals.some((g) => /^(?:-c|--config-env=)?alias\./i.test(g))) out.hidden = true;
      }
      if (
        (git.sub === "config" && !git.subArgs.some((a) => /^--(?:get|list|show-origin)/.test(a))) ||
        (GIT_WRITE.has(git.sub) && !(git.sub === "stash" && git.subArgs[0] === "list"))
      ) {
        out.gitWrite = true;
      }
      const to = git.subArgs;
      if (
        (git.sub === "config" && !to.some((a) => /^(?:--(?:get|list|show-origin|show-scope|name-only)|-l|get|list)/.test(a)) && to.filter((a) => !a.startsWith("-")).length > 1) ||
        (git.sub === "remote" && /^(?:add|remove|rm|rename|set-)/.test(to[0] ?? "")) ||
        (git.sub === "submodule" && to[0] === "add") ||
        (["push", "branch"].includes(git.sub) && to.some((a) => /^(?:-u|--set-upstream(?:-to)?)(?:=|$)/.test(a)))
      ) {
        // Git keeps these in its own settings, where it also reads which programs to run.
        out.changed.push(path.join(gitCwd, ".git", "config"));
        out.paths.push(path.join(gitCwd, ".git", "config"));
      }
      if (["archive", "bundle", "format-patch", "fast-export"].includes(git.sub)) {
        out.sensitive ??= "git history";
      }
    }

    if (
      (["npm", "pnpm", "yarn", "bun"].includes(bin) && args.some((a) => a === "-g" || a === "--global" || a === "--location=global")) ||
      MACHINE_BINS.has(bin)
    ) {
      out.outside ??= "Changes settings outside this folder.";
    }

    if (SHELLS.has(bin)) {
      allRead = false;
      const cIdx = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$|^(?:-|\/\/?)(?:c|command|k)$/i.test(a));
      if (args.some((a) => /^-(?:e|enc|encodedcommand)$/i.test(a))) {
        out.outside ??= "Runs an encoded shell script.";
      } else if (cIdx >= 0) {
        let sIdx = cIdx + 1;
        let badOpt = false;
        while (sIdx < args.length && args[sIdx]!.startsWith("-")) {
          const flag = args[sIdx++]!;
          if (flag === "--") break;
          if (!/^-[a-zA-Z]+$/.test(flag) || /[oO]/.test(flag)) {
            badOpt = true;
            break;
          }
        }
        if (badOpt || !args[sIdx]) {
          out.outside ??= "Runs a shell with complex options.";
        } else {
          const subShell: CommandShell = bin === "cmd" ? "cmd" : bin === "powershell" || bin === "pwsh" ? "powershell" : "posix";
          mergeInner(checkCommand(args.slice(sIdx).join(" "), projectPath, curCwd, subShell, extraRoots));
        }
      } else if (!args.some((a) => /^-file$/i.test(a)) && !(shell === "posix" && runsScript(args, curCwd))) {
        out.outside ??= "Runs an interactive or piped shell.";
        out.hidden = true;
      }
    }

    if (bin === "eval") {
      const evalArgs = args[0] === "--" ? args.slice(1) : args;
      if (evalArgs.length > 0) mergeInner(checkCommand(evalArgs.join(" "), projectPath, curCwd, shell, extraRoots));
    }
    if (bin === "alias" && args.some((a) => a.includes("="))) {
      out.outside ??= "Defines a shell alias that hides command execution.";
      out.hidden = true;
    }
    if (bin === "trap") {
      let tIdx = 0;
      while (tIdx < args.length && (args[tIdx] === "-p" || args[tIdx] === "-l" || args[tIdx] === "--")) {
        if (args[tIdx++] === "--") break;
      }
      const trapPos = args.slice(tIdx);
      const action = trapPos[0];
      if (trapPos.length >= 2 && action && action !== "-") {
        mergeInner(checkCommand(action, projectPath, curCwd, shell, extraRoots));
      }
    }
    if (bin === "rg" && args.some((a) => a === "--pre" || a.startsWith("--pre="))) {
      out.outside ??= "Runs an external preprocessor command via ripgrep --pre.";
    }
    for (const inside of commandsInside(bin, args, shell)) {
      const inner = checkCommand(inside, projectPath, curCwd, shell, extraRoots);
      mergeInner(inner);
      if (bin === "ssh" && inner.destructive) out.losesWork = true; // No sandbox stands around another computer.
    }

    // The end of `find … -exec … \;`. The shells of Windows leave the backslash, and there it also names the whole drive.
    const endsExec = (k: number) =>
      shell !== "posix" && bin === "find" && (args[k] === "\\;" || (args[k] === "\\" && k === args.length - 1)) && args.slice(0, k).some((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a));
    if (bin === "find" || bin === "fd") {
      for (let idx = 0; idx < args.length; idx++) {
        if (!/^-(?:exec|execdir|ok|okdir|x|X)$|^--exec(?:-batch)?$/.test(args[idx]!)) continue;
        let end = idx + 1;
        while (end < args.length && args[end] !== ";" && args[end] !== "+" && !endsExec(end)) end++;
        if (end > idx + 1) {
          mergeInner(checkCommand(args.slice(idx + 1, end).map((w) => quoteFor(w, shell)).join(" "), projectPath, curCwd, shell, extraRoots));
        }
        idx = end;
      }
    }

    const destroys = isDestructive(bin, args, shell, git, gitCwd);
    const removesFiles = /^(?:rm|rmdir|unlink)$/.test(bin);
    if (destroys) out.destructive = true;
    if (destroys && !removesFiles) out.losesWork = true;
    const pub = isPublish(bin, args, git);
    out.publishes ||= pub.publishes;
    out.pushesGit ||= pub.pushesGit;

    if (
      (bin === "env" && !args.some((a, idx) => !/^-|=/.test(a) && !/^(?:-[uC]|--unset|--chdir)$/.test(args[idx - 1] ?? ""))) ||
      (bin === "printenv" && !(args.length === 1 && args[0] === "PATH")) ||
      (["set", "export"].includes(bin) && !args.some((a) => /^-[euo]|=/.test(a))) ||
      (["echo", "printf"].includes(bin) && shell === "posix" && args.some((a) => NAMES_A_KEY.test(a))) ||
      (["declare", "typeset"].includes(bin) && (args.includes("-p") || args.every((a) => a === "-x")))
    ) {
      out.leaks ??= "Prints environment variables that may hold keys.";
    }
    if (["node", "python", "python3", "ruby", "perl", "php", "awk", "jq"].includes(bin) && SECRET_CODE.test(command)) {
      out.leaks ??= "Reads environment secrets.";
    }

    const urls = args.flatMap((a) => {
      const m = /^--(?:url|doh-url)=(.+)$/i.exec(a);
      return m ? [m[1]!] : /^https?:\/\//i.test(a) ? [a] : [];
    });
    const allLocal =
      urls.length > 0 &&
      urls.every((u) => LOCALHOST_URL.test(u)) &&
      !args.some((a) => a === "-x" || a === "--proxy" || a === "--doh-url" || a.startsWith("--doh-url="));
    const sendsData = args.some(
      (a) =>
        /^-[a-zA-Z]*[dFTKHx]|^--(?:data|form|upload-file|json|post-|body-|proxy)|^-InFile/i.test(a) &&
        !/^-[a-zA-Z]*f(?![a-zA-Z]*[dFTKHx])/.test(a),
    );
    if (
      NET_EXFIL.has(bin) ||
      (["curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod"].includes(bin) &&
        sendsData &&
        (!allLocal || SECRET_VAR_IN_NET.test(command))) ||
      (["scp", "rsync", "rclone"].includes(bin) && args.at(-1)?.includes(":") && !args.at(-1)?.startsWith("http")) ||
      (["aws", "gsutil"].includes(bin) && /^(?:s3|gs):\/\//.test(args.at(-1) ?? ""))
    ) {
      out.leaks ??= "Sends local data over the network.";
    }

    if (["cd", "chdir", "pushd", "set-location", "sl", "push-location"].includes(bin)) {
      if (shell === "cmd" && args.length === 0) continue; // It says where it is.
      hadCd = true;
      const dest = args.find((a) => !a.startsWith("-") && !/^\/d$/i.test(a)) ?? "~";
      resolveTok(dest, false);
      const next = dest === "~" || dest.startsWith("~/") ? path.join(os.homedir(), dest.slice(1)) : physicalPath(dest.replace(/\\/g, "/"), curCwd);
      // It counts as a read when it opens the line, and goes to a folder that is there and is no link and no other repository.
      const plain = seg === parsed.segments[0] && args.filter((a) => !/^\/d$/i.test(a)).length === 1 && !/^(?:pushd|push-location)$/.test(bin);
      const inRoot = path.relative(root, next).split(path.sep);
      const straight = next === path.resolve(curCwd, dest.replace(/\\/g, "/")) && !inRoot.some((_, i) => isGitDir(path.join(root, ...inRoot.slice(0, i + 1))) && path.join(root, ...inRoot.slice(0, i + 1)) !== root);
      if (!plain || parsed.hasGlob || !straight || onOtherComputer(next) || !fs.statSync(next, { throwIfNoEntry: false })?.isDirectory()) allRead = false;
      if (inAllowed(next)) curCwd = next;
      continue;
    }

    const segRead = isExactRead({ ...seg, argv: segArgv }, shell, curCwd, root, git);
    if (!segRead) {
      allRead = false;
      nonReadSegs.push({ ...seg, argv: segArgv });
    }

    if (
      bin === "rg" ||
      (bin === "findstr" && args.some((a) => /^\/s$/i.test(a))) ||
      (shell !== "posix" &&
        ((["gci", "get-childitem"].includes(bin) && args.some((a) => /^-(?:r|recurse)$/i.test(a))) ||
          (bin === "dir" && args.some((a) => /^\/s$/i.test(a))) ||
          ["sls", "select-string"].includes(bin))) ||
      (["grep", "egrep", "fgrep"].includes(bin) && args.some((a) => /^-[a-zA-Z0-9]*[rR]|--recursive|--directories/.test(a)))
    ) {
      out.recursiveSearch = true;
      // The pattern and the filters are no places, also when there is a folder called that.
      const given = args.filter((a, at) => !a.startsWith("-") && !(shell === "cmd" && /^\/[a-z]/i.test(a)) && !/^(?:-[egt]|--(?:regexp|type|i?glob|include|exclude(?:-dir)?))$/.test(args[at - 1] ?? ""));
      const patternFirst = /^(?:rg|[ef]?grep)$/.test(bin) && !args.some((a) => /^-e|^--regexp|^--files$/.test(a));
      const dirs = given
        .slice(patternFirst ? 1 : 0)
        .flatMap((a) => (/[*?[]/.test(a) ? (placesBehind(a.replace(/\\/g, "/"), curCwd) ?? [a]) : [a]))
        .map((d) => path.resolve(curCwd, d.replace(/\\/g, "/")))
        .filter((dir) => !onOtherComputer(dir) && fs.existsSync(dir));
      const safeFilters: boolean[] = [];
      if (bin === "findstr") for (const a of args) if (/^[^/].*\*/.test(a)) safeFilters.push(isSafeCodeGlob(path.win32.basename(a)));
      const hasTypeNot = args.some((a) => /^(?:-T|--type-(?:not|add|clear)(?:=|$))/.test(a));
      for (let idx = 0; idx < args.length; idx++) {
        const a = args[idx]!;
        const next = args[idx + 1] ?? "";
        if (/^(?:-t|--type)$/.test(a)) {
          safeFilters.push(SAFE_RG_TYPE.test(next));
          idx++;
        } else if (a.startsWith("--type=")) {
          safeFilters.push(SAFE_RG_TYPE.test(a.slice(7)));
        } else {
          const globVal = /^(?:--include|-g|--glob|--iglob)$/.test(a)
            ? (idx++, next)
            : a.startsWith("--include=")
              ? a.slice(10)
              : /^--i?glob=/.test(a)
                ? a.slice(a.indexOf("=") + 1)
                : undefined;
          if (globVal !== undefined && !globVal.startsWith("!")) {
            if (findSensitivePath(`/${globVal}`) || findSensitivePath(globVal)) out.sensitive ??= globVal;
            safeFilters.push(isSafeCodeGlob(globVal));
          }
        }
      }
      // These give names only, not what is in the files.
      const namesOnly = (["dir", "gci", "get-childitem"].includes(bin) || (bin === "rg" && listsFiles(args))) && !parsed.composed;
      if (!namesOnly && (hasTypeNot || safeFilters.length === 0 || !safeFilters.every(Boolean)) && !out.sensitive) {
        const hidden = bin !== "rg" || readsHidden(args);
        const found = (dirs.length ? dirs : [curCwd]).flatMap((dir) => sensitiveFilesIn(dir, { hidden, most: 1 }))[0];
        if (found) out.sensitive = path.relative(root, found) || found;
      }
    }

    const isRem = /^(?:g?rm|rmdir|unlink|mv|del|erase|rd|remove-item|ri|rimraf|srm|shred|trash)$/.test(bin) || git?.sub === "rm";
    // `find ~ -delete` empties the folder. `find ~ -name x -delete` does not.
    const empties = bin === "find" && args.includes("-delete") && !args.some((a) => /^-(?:i?name|i?path|i?wholename|i?regex|type|size|empty|newer|[mac](?:time|min))$/.test(a));
    const isPatternCmd = ["grep", "egrep", "fgrep", "rg", "findstr", "sed", "awk"].includes(bin);
    const isSafePatternTok = (t?: string) => Boolean(t && !(/[*?\[]/.test(t) && (t.includes("..") || t.startsWith("/") || t.startsWith("~"))));
    const takesNonPathVal = (tok: string, next?: string): boolean =>
      (isPatternCmd &&
        ((/^(?:-[ABCGm]|--(?:max-count|context|after-context|before-context))$/.test(tok) && /^\d+$/.test(next ?? "")) ||
          (/^(?:-e|--regexp)$/.test(tok) && isSafePatternTok(next)) ||
          // A filter is not a place: `rg -g 'src/**'`. What it lets through is looked at above.
          (bin === "rg" && /^(?:-g|--i?glob)$/.test(tok)) ||
          (/^(?:-t|--type|--type-not|--color|--colors)$/.test(tok) && /^[a-z0-9_-]+$/i.test(next ?? "")))) ||
      (git !== undefined && ["commit", "tag", "notes", "stash"].includes(git.sub) && /^(?:-m|--message)$/.test(tok));

    let firstPos = -1;
    // `rg --files` has no pattern: its first word is a place already.
    if (isPatternCmd && !(bin === "rg" && listsFiles(args)) && !args.some((a) => a === "-e" || a === "--regexp" || a.startsWith("--regexp="))) {
      for (let idx = 0; idx < args.length; idx++) {
        const x = args[idx]!;
        if (x === "--") {
          firstPos = idx + 1;
          break;
        }
        if (takesNonPathVal(x, args[idx + 1]) || (bin === "sed" && x === "-i" && args[idx + 1] === "")) {
          idx++;
          continue;
        }
        if (!x.startsWith("-") && !(shell === "cmd" && /^\/[a-z]/i.test(x))) {
          firstPos = idx;
          break;
        }
      }
    }

    const removesBefore = out.removes.length;
    let seenSep = false;
    for (let k = 0; k < args.length; k++) {
      const tok = args[k]!;
      if (tok === "--") {
        seenSep = true;
        continue;
      }
      if (endsExec(k)) continue;
      if (
        (["node", "python", "python3", "ruby", "perl", "php"].includes(bin) && /^-(?:e|p|c|r|-eval)$/.test(tok)) ||
        (bin === "find" && /^-(?:i?name|i?path|i?wholename|type|maxdepth|mindepth)$/.test(tok)) ||
        takesNonPathVal(tok, args[k + 1])
      ) {
        k++;
        continue;
      }
      if (tok === "--output" || tok === "-o" || tok === "--output-file" || tok === "-OutFile") {
        if (args[k + 1]) resolveTok(args[++k]!, true, gitCwd, seenSep);
        continue;
      }
      if (tok.startsWith("--output=")) {
        resolveTok(tok.slice(9), true, gitCwd, seenSep);
        continue;
      }
      if (git && tok.startsWith("-L") && tok.includes(":")) {
        resolveTok(tok.slice(tok.indexOf(":") + 1), false, gitCwd, seenSep);
        continue;
      }
      if (!seenSep && tok.startsWith("-")) {
        const kv = /^-(?:Path|LiteralPath|FilePath|OutFile|DestinationPath|g):(.+)$/i.exec(tok);
        if (kv) {
          resolveTok(kv[1]!, /OutFile|DestinationPath/i.test(tok), gitCwd, seenSep);
        } else if (
          tok.includes("=") &&
          !/^--(?:format|pretty|color|colors|type|type-not|date|sort|max-count|context|after-context|before-context|regexp|glob|iglob|include|exclude|exclude-dir|abbrev|stat|color-words|word-diff)=/i.test(tok)
        ) {
          const val = tok.slice(tok.indexOf("=") + 1);
          if (val && (/[/.\\~*?]/.test(val) || hasEntry(path.resolve(gitCwd, val)))) {
            resolveTok(val, false, gitCwd, seenSep);
          }
        }
        continue;
      }
      if (!seenSep && /[*?[]/.test(tok) && standsForOption(tok, curCwd)) out.outside ??= `Stands for a file that is named like an option: ${tok}.`;
      if ((isPatternCmd && k === firstPos && isSafePatternTok(tok)) || (git && k === 0)) continue;
      for (const piece of shell !== "posix" ? tok.split(/[+,;=]/) : [tok]) {
        const existsHere = segRead && !NON_PATH_READ.has(bin) && hasEntry(path.resolve(gitCwd, piece));
        const onDrive = shell !== "posix" && /^[a-z]:/i.test(piece) && !NON_PATH_READ.has(bin);
        if (/[/.\\~*?]/.test(piece) || !segRead || existsHere || onDrive) {
          const beforeLen = out.paths.length;
          resolveTok(piece, !segRead, gitCwd, seenSep);
          if (empties && out.paths.length > beforeLen) out.removes.push(out.paths.at(-1)!);
          if (isRem && !(bin === "mv" && k === args.length - 1) && out.paths.length > beforeLen) {
            out.removes.push(out.paths.at(-1)!);
            if (destroys && removesFiles && isInside(out.paths.at(-1)!, root)) out.losesWork = true;
          }
        }
      }
    }
    // `git ls-files | xargs rm`: which files they are only shows once it runs.
    if (destroys && removesFiles && out.removes.length === removesBefore) out.losesWork = true;
  }

  if (out.hidden) {
    const could = couldDo(command, shell);
    out.destructive ||= could.destroys;
    out.losesWork ||= could.destroys;
    out.publishes ||= could.publishes;
    out.pushesGit ||= could.pushesGit;
  }

  if (parsed.composed && !hadCd && !parsed.hasVar && nonReadSegs.length === 1 && nonReadSegs[0]!.redirects.length === 0) {
    out.grantPattern = nonReadSegs[0]!.argv.map((w) => quoteFor(w, shell)).join(" ");
  }
  out.readOnly =
    allRead &&
    !out.destructive &&
    !out.publishes &&
    !out.pushesGit &&
    !out.outside &&
    !out.complex &&
    !out.sensitive &&
    !out.leaks;
  return out;
}
