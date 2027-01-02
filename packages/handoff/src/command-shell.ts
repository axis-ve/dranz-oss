import { readPosix } from "./shell-tree.js";

/** Shell grammar used by a command line. */
export type CommandShell = "posix" | "cmd" | "powershell";
export { gateReady } from "./shell-parser.js";
export const defaultShell = (): CommandShell => (process.platform === "win32" ? "cmd" : "posix");

export interface ParsedSegment {
  before: string;
  argv: string[];
  redirects: string[];
  hasMeta: boolean;
  /** The program may split these words in another way than they are written. Only on Windows, where it does that itself. */
  splitsAnew?: boolean;
}

export interface SplitLine {
  segments: ParsedSegment[];
  nested: string[];
  composed: boolean;
  unclosed: boolean;
  unparsedSub: boolean;
  hasSub: boolean;
  hasBrace: boolean;
  hasVar: boolean;
  hasGlob: boolean;
  hasComplex: boolean;
  hasPsProvider: boolean;
}

/** Every sign that is not seen, and every space besides the usual ones. PowerShell and programs do not agree on which of them part words. */
const UNUSUAL_SPACE = /[^\P{C}\t\n\r]|[^\P{Z} ]/u;
const HARMLESS_REDIR = /^(?:\/dev\/(?:null|stdout|stderr)|nul|\$null)$/i;
const PS_PROVIDER = /^(?:[a-z][\w.+\\-]*::|(?:env|hkcu|hklm|hkcr|hkcc|hkus|cert|alias|function|variable|wsman):)/i;

/** Splits one simple literal command line into words; returns undefined on operators, open quotes, vars, globs, or redirects. */
export function plainWords(command: string): string[] | undefined {
  const s = splitLine(command, "posix");
  if (s.unclosed || s.composed || s.hasSub || s.hasBrace || s.hasVar || s.hasGlob || s.hasComplex || s.segments.length !== 1) {
    return undefined;
  }
  const seg = s.segments[0]!;
  return seg.redirects.length === 0 && !seg.hasMeta && seg.argv.length > 0 ? seg.argv : undefined;
}

function isSimpleArith(inner: string): boolean {
  if (!inner.startsWith("(") || !inner.endsWith(")") || /[;\n`$]/.test(inner)) return false;
  for (let i = 0, depth = 0; i < inner.length; i++) {
    depth += inner[i] === "(" ? 1 : inner[i] === ")" ? -1 : 0;
    if ((depth === 0 && i < inner.length - 1) || depth < 0) return false;
  }
  return true;
}

function extractNested(src: string): { nested: string[]; unparsed: boolean } {
  const nested: string[] = [];
  let inDouble = false;
  let unparsed = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === "\\" && src[i + 1]) {
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      while (++i < src.length && src[i] !== "'") {
        // skip single-quoted text
      }
      continue;
    }
    if ((ch === "$" || (!inDouble && (ch === "<" || ch === ">"))) && src[i + 1] === "(") {
      const quotes: Array<"'" | '"' | null> = [null];
      let j = i + 2;
      for (; j < src.length && quotes.length > 0; j++) {
        const c = src[j]!;
        const q = quotes[quotes.length - 1];
        if (q === "'") {
          if (c === "'") quotes[quotes.length - 1] = null;
        } else if (q === '"') {
          if (c === "\\" && src[j + 1]) j++;
          else if (c === '"') quotes[quotes.length - 1] = null;
          else if (c === "$" && src[j + 1] === "(") {
            quotes.push(null);
            j++;
          }
        } else if (c === "\\" && src[j + 1]) {
          j++;
        } else if (c === "'" || c === '"') {
          quotes[quotes.length - 1] = c;
        } else if (c === "(") {
          quotes.push(null);
        } else if (c === ")") {
          quotes.pop();
        }
      }
      if (quotes.length === 0) {
        const inner = src.slice(i + 2, j - 1);
        if (/\bcase\b/.test(inner)) unparsed = true;
        if (!(ch === "$" && src[i + 2] === "(" && isSimpleArith(inner))) nested.push(inner);
      } else {
        unparsed = true;
        nested.push(src.slice(i + 2));
      }
      i = j - 1;
    } else if (ch === "`") {
      let j = i + 1;
      while (j < src.length && !(src[j] === "`" && src[j - 1] !== "\\")) j++;
      if (j < src.length) {
        nested.push(src.slice(i + 1, j));
      } else {
        unparsed = true;
        nested.push(src.slice(i + 1));
      }
      i = j;
    }
  }
  return { nested, unparsed };
}

/** Splits a command line into its commands. POSIX shells are read with a real grammar, see `shell-tree.ts`. */
export const splitLine = (source: string, shell: CommandShell = "posix"): SplitLine => (shell === "posix" ? readPosix(source) : splitWindows(source, shell));

/** Whether cmd puts something else for the `%` here. In `%NAME:old=new%` there can be spaces. `%h %an` in a Git format is no variable. */
function isCmdVariable(source: string, at: number): boolean {
  if (/[~*\d%]/.test(source[at + 1] ?? "")) return true;
  const end = source.indexOf("%", at + 1);
  const name = source.slice(at + 1, end);
  return end > at && (!/\s/.test(name) || /^[^:]*:(?:~|.*=)/s.test(name));
}

/** Splits a line of cmd.exe or PowerShell, for which there is no grammar here. What it is not sure of, it marks as complex. */
function splitWindows(source: string, shell: "cmd" | "powershell"): SplitLine {
  const segments: ParsedSegment[] = [];
  let argv: string[] = [];
  let redirects: string[] = [];
  let cur = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  let before = "";
  let hasMeta = false;
  let expectRedir = false;
  let redirFd = false;
  /** After `>&` comes the number of a stream. After `>` the same number is the name of a file. */
  let redirStream = false;
  /**
   * A program on Windows gets one line and splits it itself. It takes `\"` and `""` for a quote, which cmd does not. Windows PowerShell
   * hands quotes in a word over as they are, and leaves an empty word out.
   */
  let splitsAnew = false;
  let composed = false;
  let hasSub = false;
  let hasBrace = false;
  let hasVar = false;
  let hasGlob = false;
  let hasPsProvider = false;
  let hasComplex = UNUSUAL_SPACE.test(source) || (shell === "powershell" && /[\u2018-\u201f]/.test(source));

  /** Whether the shell puts something else here. `%h %an` in a Git format is no variable of cmd, and `$null` is always nothing. */
  const fillsIn = (at: number): boolean =>
    shell === "cmd" ? source[at] === "!" || (source[at] === "%" && isCmdVariable(source, at)) : source[at] === "$" && !/^\$null(?![\w:])/i.test(source.slice(at, at + 6));

  const pushWord = () => {
    if (!inWord) return;
    if (shell === "powershell") {
      if (PS_PROVIDER.test(cur)) hasPsProvider = true;
      // What follows up to the end of the line goes to the program unread, quotes too.
      if (cur === "--%") hasComplex = true;
      if (!cur || cur.includes('"') || /\s.*\\$/s.test(cur)) splitsAnew = true;
    }
    if (expectRedir) {
      if (!(redirFd && (HARMLESS_REDIR.test(cur) || (redirStream && /^[12]$/.test(cur))))) {
        redirects.push(cur);
        hasMeta = true;
      }
      expectRedir = false;
      redirFd = false;
      redirStream = false;
    } else {
      argv.push(cur);
    }
    cur = "";
    inWord = false;
  };

  const pushSeg = (nextBefore: string) => {
    pushWord();
    if (argv.length > 0 || redirects.length > 0) {
      segments.push({ before, argv, redirects, hasMeta, ...(splitsAnew ? { splitsAnew } : {}) });
    }
    before = nextBefore;
    argv = [];
    redirects = [];
    hasMeta = false;
    splitsAnew = false;
    expectRedir = false;
    redirFd = false;
    redirStream = false;
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1] ?? "";
    if (shell === "cmd" && ch === '"' && source[i - 1] === "\\") splitsAnew = true;

    if (quote === "'") {
      if (ch === "'") {
        if (shell === "powershell" && next === "'") {
          cur += "'";
          i++;
        } else {
          quote = null;
        }
      } else {
        cur += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        if (next === '"') splitsAnew = true;
        continue;
      }
      // For cmd the line ends here, in quotes or not.
      if (shell === "cmd" && (ch === "\n" || ch === "\r")) hasComplex = true;
      if (shell === "powershell" && ch === "`" && next) {
        cur += next;
        i++;
        continue;
      }
      if (ch === "$" && next === "(") {
        hasSub = true;
        hasMeta = true;
      }
      if (fillsIn(i)) {
        hasVar = true;
        hasMeta = true;
      }
      cur += ch;
      continue;
    }

    if (ch === "#" && !inWord && shell !== "cmd") {
      hasComplex = true;
      while (i < source.length && source[i] !== "\n") i++;
      if (i < source.length) {
        composed = true;
        pushSeg("\n");
      }
      continue;
    }

    if ((shell === "cmd" && ch === "^") || (shell === "powershell" && ch === "`")) {
      if (next) {
        hasComplex = true;
        if (next !== "\n") {
          cur += next;
          inWord = true;
        }
        i++;
        continue;
      }
    }

    if ((ch === "'" && shell !== "cmd") || ch === '"') {
      // `@'` opens a text that ends at `'@` on a line of its own. Until then no quote counts.
      if (shell === "powershell" && source[i - 1] === "@") hasComplex = true;
      quote = ch;
      inWord = true;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      composed = true;
      pushSeg("\n");
      continue;
    }
    if (ch === "(" || ch === ")") {
      hasComplex = true;
      composed = true;
      pushSeg(ch);
      continue;
    }

    if (
      (ch === ";" && shell !== "cmd") ||
      (ch === "&" && next === "&") ||
      (ch === "|" && next === "|") ||
      ch === "|" ||
      (ch === "&" && next !== ">")
    ) {
      if ((ch === ";" && next === ";") || (ch === "|" && next === "&") || (ch === "&" && (next === "!" || next === "|"))) {
        hasComplex = true;
      }
      composed = true;
      const op = (ch === "&" && next === "&") || (ch === "|" && next === "|") ? ch + next : ch;
      if (op.length === 2) i++;
      pushSeg(op);
      continue;
    }

    if (ch === ">" || ch === "<" || (ch === "&" && next === ">") || (/^[0-9]$/.test(ch) && !inWord && (next === ">" || next === "<"))) {
      const hadFd = /^[0-9]$/.test(ch);
      if (hadFd) i++;
      if (source[i] === "&") i++;
      const op = source[i]!;
      const toStream = source[i + 1] === "&";
      if (source[i + 1] === op || source[i + 1] === "|" || source[i + 1] === "&" || source[i + 1] === "!") {
        if (op === "<" && source[i + 1] === "<") {
          hasComplex = true;
          composed = true;
        }
        i++;
      }
      if ((op === "<" || op === ">") && source[i + 1] === "(") {
        hasSub = true;
        hasComplex = true;
      }
      pushWord();
      expectRedir = true;
      redirFd = hadFd && op === ">";
      redirStream = toStream;
      continue;
    }

    if (/\s/.test(ch)) {
      pushWord();
      continue;
    }
    if (
      (ch === "$" && (next === "(" || next === "'" || next === '"' || next === "[")) ||
      (ch === "=" && next === "(")
    ) {
      hasSub = true;
      hasComplex = true;
      hasMeta = true;
    }
    if (ch === "!" && shell !== "powershell") {
      hasComplex = true;
      hasMeta = true;
    }
    if (ch === "{" || ch === "}") {
      hasBrace = true;
      hasComplex = true;
      hasMeta = true;
    }
    if (ch === "*" || ch === "?" || ch === "[") {
      hasGlob = true;
      hasMeta = true;
    }
    if (fillsIn(i)) {
      hasVar = true;
      hasMeta = true;
    }
    cur += ch;
    inWord = true;
  }

  pushSeg("");
  const sub = shell !== "cmd" && hasSub ? extractNested(source) : { nested: [], unparsed: false };
  return {
    segments,
    nested: sub.nested,
    composed,
    unclosed: quote !== null,
    unparsedSub: sub.unparsed,
    hasSub,
    hasBrace,
    hasVar,
    hasGlob,
    hasComplex,
    hasPsProvider,
  };
}

export function quoteFor(word: string, shell: CommandShell): string {
  if (shell === "posix") {
    return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
  }
  if (/^[\w@+:./\\-]+$/.test(word)) return word;
  return shell === "cmd"
    ? `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`
    : `'${word.replaceAll("'", "''")}'`;
}

export const showHidden = (command: string): string =>
  command.replace(/[^\P{C}\t\n]|[^\P{Z} ]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
