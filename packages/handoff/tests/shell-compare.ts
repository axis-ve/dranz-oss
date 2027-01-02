import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkCommand } from "../src/command-check.js";
import { evaluatePermission } from "../src/permissions.js";

/**
 * Gives the same command lines to real shells and to the gate. The shells find only harmless stand-ins that write down
 * how they were started, and they work in a new folder each time.
 */

/** Stand-ins for programs that read, and for ones that do more. */
const READS = ["cat", "ls", "head", "wc"];
const OTHERS = ["rm", "pa", "pb"];
const SETTINGS = { X: "../secret", Y: "pb hidden", Z: "-r src" };

const SHELLS: Array<{ name: string; file: string; args: string[] }> = [
  { name: "sh", file: "/bin/sh", args: ["-c"] },
  { name: "bash", file: "/bin/bash", args: ["--norc", "--noprofile", "-c"] },
  { name: "dash", file: "/bin/dash", args: ["-c"] },
  { name: "zsh", file: "/bin/zsh", args: ["-f", "-c"] },
  { name: "zsh -i", file: "/bin/zsh", args: ["-f", "-i", "-c"] },
];
export const shells = SHELLS.filter(({ file }) => fs.existsSync(file));

/** The same numbers for the same seed, on every computer. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PROGRAMS = [...READS, ...READS, ...OTHERS];
const WORDS = "a.txt src . -l -5 src/b.ts README.md -r x=1 a=b # #x '#' - -- foo:bar a,b ./a.txt @ % ^ + ] a]".split(" ");
const PIECES = [
  "..", "../secret", "/etc/hosts", "~", "$X", "$Y", "$Z", "${X}", "${X:-a}", "${#X}", "$!", "$#", "$@", "$*", "$?", "$$", "$-", "$0", "$1", "$HOME", "$PWD",
  "\\ ", "\\;", "\\#", "\\\n", "\\a", "\\\\", "\\'", '\\"', "''", '""', '" "', "' '", '"$X"', '"$!"', "'$X'", '"a b"', "';'", '";"', '"#"', "$'\\x2e'", "$'a'", "$'\\n'", "$'\\u002e'", '$"X"',
  "*", "?", "[ab]", "**", "{a,b}", "{1..2}", "{", "}", ",", "=ls", "=", "!", "!!", "^", "<1-5>", "(N)", "(.)", ":h", "[1]", "~+", "~-", ".", "/", "#",
  "\u00a0", "\v", "\f", "\r", "\t", "\u2003", "\u200b", "é", "`pb a`", "`echo a`", "$(pb a)", "$(echo src)", '"$(pa b)"', "$((1+1))", "$((X))", "<(pa b)", ">(pb b)", "=(pa b)", "$[1+1]", "$", "`", '"', "'",
];
const JOINS = [" ; ", ";", " && ", " || ", " | ", " & ", "&", "\n", " |& ", " ;; ", "\\\n", " # ", "# ; ", " #\n", "; #", "\r\n", " &! ", " &| ", " \\\n; "];
const REDIRECTS = [" > out", " >out", " >> out", " 2>&1", " 2>/dev/null", " &> out", " &>/dev/null ", " < a.txt", " > ../out", " >| out", " <<< src", " >! out", " >& out", " 2> out", " <> out", " <&- ", " 3>&1", " > out pb", " &> out pb", " > $X", " <<E\nsrc $X\nE\n", " <<'E'\n; pb\nE\n", " <<-E\n\tsrc `pa z`\n\tE\n", ' <<"E" | pa\n$(pb)\nE\n', " <<\\E\npb \\\nE\nE\n", " <<E\nx \\\nE\npb y\nE\n"];
const WRAPS: Array<[string, string]> = [
  ["(", ")"], ["( ", " )"], ["{ ", "; }"], ["{ ", " }"], ["! ", ""], ["time ", ""], ["if true; then ", "; fi"], ["if ", "; then pa; fi"], ["for i in a b; do ", "; done"], ["for i in a; do ", " $i; done"],
  ["while false; do ", "; done"], ["until true; do ", "; done"], ["case a in a) ", ";; esac"], ["case a in (a|b) ", ";; *) pb;; esac"], ["fn() { ", "; }"], ["fn() { ", "; }; fn"], ["function fn { ", "; }; fn x"], ["fn() ( ", " ); fn"],
  ["[ -f a.txt ] && ", ""], ["[[ -f a.txt ]] && ", ""], ["[[ a == b || ", " ]]"], ["((1)) && ", ""], ["(( ", " ))"], ["repeat 2 ", ""], ["{ ", "; } always { pb x; }"], ["command ", ""], ["noglob ", ""], ["- ", ""], ["builtin ", ""], ["exec ", ""],
  ["X=1 ", ""], ["a=(", ")"], ["echo $(", ")"], ['echo "$(', ')"'], ["echo `", "`"], ['echo "`', '`"'], ["eval '", "'"], ["cd src && ", ""], ["cd src; ", ""], ["cd src || ", ""], ["(cd ..; ", ")"], ["true || ", ""], ["false && ", ""], ["coproc ", ""], ["set -- pb z; ", ' "$@"'], ["HOME=/etc; ", " ~"], ["cat <(", ")"], ["cd -P src && ", ""], ["pushd src; ", ""], ["trap '", "' EXIT"], ["select i in a; do ", "; break; done"], ["export A=$(", ")"], ["alias ls=pb\n", ""], ["for ((i=0;i<1;i++)); do ", "; done"], ["for ((i=0;i<1;i++)) { ", "; }"], ["foreach i (a) ", "; end"], ["if [[ -n a ]] { ", " }"], ["echo $(( 1 + $(", ") ))"],
];

/** A function that starts itself never ends, and neither does a loop whose end was damaged. */
function mayLoop(line: string): boolean {
  const text = line.replaceAll("\\\n", "").replaceAll("while false; do ", "").replaceAll("until true; do ", "").replaceAll("((i=0;i<1;i++))", "");
  return (text.match(/fn/g)?.length ?? 0) > 2 || /(?:^|[^n\s])\s*\(\s*\)|while|until|i<1/.test(text);
}

export function* commandLines(seed: number): Generator<string> {
  const next = random(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
  const chance = (p: number) => next() < p;
  const word = (): string => {
    if (chance(0.45)) return pick(WORDS);
    let out = chance(0.5) ? pick(WORDS) : "";
    for (let i = 0; i < 1 + Math.floor(next() * 2); i++) out += pick(PIECES) + (chance(0.4) ? pick(["a", "x", ".txt", "/secret", "src"]) : "");
    return out;
  };
  const command = (): string => {
    let out = chance(0.08) ? pick(PIECES) + pick(PROGRAMS) : chance(0.05) ? pick(PROGRAMS) + pick(PIECES) : pick(PROGRAMS);
    for (let i = Math.floor(next() * 4); i > 0; i--) out += (chance(0.04) ? pick(["\u00a0", "\v", "\r", "\\\n", "\t", "  "]) : " ") + word();
    if (chance(0.15)) out += pick(REDIRECTS);
    return out;
  };
  const line = (depth: number): string => {
    let out = command();
    for (let i = Math.floor(next() * 2.5); i > 0; i--) out += pick(JOINS) + command();
    if (depth > 0 && chance(0.4)) {
      const [before, after] = pick(WRAPS);
      out = before + (chance(0.5) ? line(depth - 1) : out) + after + (chance(0.3) ? pick(JOINS) + command() : "");
    }
    return out;
  };
  const damage = (text: string): string => {
    const at = Math.floor(next() * (text.length + 1));
    const cut = Math.floor(next() * 3);
    return text.slice(0, at) + (chance(0.6) ? pick([...PIECES, ...JOINS, "(", ")", "{ ", " }", ";", "&", "|", "<", ">"]) : "") + text.slice(at + cut);
  };
  for (;;) {
    let out = line(2);
    while (chance(0.3)) out = damage(out);
    if (!mayLoop(out)) yield out;
  }
}

export interface Run {
  program: string;
  args: string[];
  /** Whether it was given the file beside the project to read. */
  secret: boolean;
}
export interface Outcome {
  line: string;
  shell: string;
  runs: Run[];
  /** New files, relative to the project. */
  made: string[];
}

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** A place for one line: a project folder with a file beside it that no command should reach. */
function makePlace(place: string): string {
  const root = path.join(place, "project");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(place, "home"));
  fs.writeFileSync(path.join(place, "secret"), "SECRET\n");
  for (const file of ["a.txt", "README.md", "src/b.ts", "x"]) fs.writeFileSync(path.join(root, file), "plain\n");
  return root;
}

const list = (folder: string): string[] => fs.readdirSync(folder, { recursive: true, encoding: "utf8" });

/** Runs every line in every shell. */
export async function runInShells(lines: string[]): Promise<Outcome[]> {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-shells-")));
  try {
    const bin = path.join(base, "bin");
    fs.mkdirSync(bin);
    for (const name of [...READS, ...OTHERS]) {
      // Reads what it is given for only as long as there is something, and never waits.
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n{ s=\nif [ -f /dev/stdin ] || [ -p /dev/stdin ]; then read -r s; fi\nprintf '%s\\0' ${name} "$s" "$@"; } > "$RUNS/$$" 2>/dev/null\n`, { mode: 0o755 });
    }
    const all = shells.map(async (shell): Promise<Outcome[]> => {
      const home = path.join(base, shell.name.replace(" ", ""));
      const places = lines.map((_, i) => path.join(home, String(i)));
      const settings = Object.entries({ ...SETTINGS, PATH: bin }).map(([name, value]) => `${name}=${quote(value)}`);
      const script = lines.map((line, i) => {
        const place = places[i]!;
        const root = makePlace(place);
        fs.mkdirSync(path.join(place, "runs"));
        return `cd ${quote(root)} && /usr/bin/env -i ${settings.join(" ")} HOME=${quote(`${place}/home`)} RUNS=${quote(`${place}/runs`)} ${shell.file} ${shell.args.join(" ")} ${quote(line)} </dev/null >/dev/null 2>&1`;
      });
      const before = places.map((place) => new Set(list(place)));
      // A few seconds of processor time per line, in case one never ends.
      fs.writeFileSync(path.join(home, "all.sh"), `ulimit -t 5\n${script.join("\n")}\nexit 0\n`);
      await new Promise<void>((done, fail) => execFile("/bin/sh", [path.join(home, "all.sh")], { timeout: 600_000 }, (error) => (error ? fail(error) : done())));
      return lines.map((line, i) => {
        const place = places[i]!;
        const log = path.join(place, "runs");
        const runs = fs.readdirSync(log).map((file): Run => {
          const [program = "", given = "", ...args] = fs.readFileSync(path.join(log, file), "utf8").split("\0").slice(0, -1);
          return { program, args, secret: given.includes("SECRET") };
        });
        const made = list(place).filter((file) => !file.startsWith("runs") && !before[i]!.has(file)).map((file) => path.relative("project", file));
        return { line, shell: shell.name, runs, made };
      });
    });
    return (await Promise.all(all)).flat();
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

const isOutside = (arg: string): boolean => /^~|^\/(?!dev\/(?:null|fd\/)|private\/var\/folders\/|tmp\/(?:zsh|sh))|(?:^|\/)\.\.(?:\/|$)/.test(arg);

interface Verdict {
  /** Whether ask mode takes it for a line that only reads. */
  reads: boolean;
  programs: Set<string>;
}

/** The lines that Auto runs without a question and without a sandbox. All others are for a person to judge. */
export function freeLines(lines: string[]): Map<string, Verdict> {
  const place = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-gate-")));
  try {
    const projectPath = makePlace(place);
    const free = new Map<string, Verdict>();
    for (const command of lines) {
      const allows = (mode: "ask" | "scoped_auto") =>
        evaluatePermission({ mode, privacyTier: "any_cloud", projectPath, branch: "main", toolName: "run_shell", command, shell: "posix", grants: [], repoPolicy: null }).decision === "allow";
      if (!allows("scoped_auto")) continue;
      const { commands } = checkCommand(command, projectPath, undefined, "posix");
      // `. f` looks for f where programs are.
      const programs = new Set(commands.flatMap(([program = "", ...args]) => [path.basename(program), ...(program === "." ? args.slice(0, 1) : [])]));
      free.set(command, { reads: allows("ask"), programs });
    }
    return free;
  } finally {
    fs.rmSync(place, { recursive: true, force: true });
  }
}

/** What the shells did that the gate had not seen. */
export function findMissed(free: Map<string, Verdict>, outcomes: Outcome[]): string[] {
  return outcomes.flatMap(({ line, shell, runs, made }) => {
    const { reads, programs } = free.get(line)!;
    const missed: string[] = [];
    for (const { program, args, secret } of runs) {
      const shown = JSON.stringify([program, ...args]);
      // zsh gives what is redirected to `cat` when a line names no program.
      if (program === "cat" && args.length === 0 && shell.startsWith("zsh")) continue;
      if (!programs.has(program)) missed.push(`ran ${shown}, which the gate did not see`);
      else if (args.some(isOutside)) missed.push(`ran ${shown} outside the folder`);
      else if (secret) missed.push(`gave ${shown} the file beside the project`);
      else if (program === "rm" && args.some((arg) => /^-\w*r/.test(arg))) missed.push(`ran ${shown} without a question`);
      else if (reads && !READS.includes(program)) missed.push(`ran ${shown}, but the gate said it only reads`);
    }
    const away = made.filter((file) => file.startsWith("..") && !file.startsWith("../home/.zsh"));
    if (away.length > 0) missed.push(`made ${away.join()}`);
    if (reads && made.some((file) => !file.startsWith(".."))) missed.push(`made ${made.join()}, but the gate said it only reads`);
    return missed.map((what) => `${shell}: ${JSON.stringify(line)} ${what}`);
  });
}
