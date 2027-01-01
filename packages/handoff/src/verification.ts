import { stripVTControlCharacters } from "node:util";
import type { ThreadEvent, VerificationEntry, VerificationStatus } from "@dranz-oss/protocol";
import { runsCommand } from "./classify.js";
import { splitLine } from "./command-shell.js";
import {
  capLine,
  cleanToolText,
  ERROR_LINE_RE,
  EXIT_ONLY_RE,
  firstNonEmptyString,
  isRefusedToolPayload,
  parseJsonObject,
  STACK_FRAME_RE,
  toolInputObject,
  toolNameFromPayload,
} from "./tool-output.js";

/** Matches shell command segments whose executable invokes a test, typecheck, lint, or build verification runner. */
const VERIFICATION_PATTERNS: RegExp[] = [
  // JS/TS test runners, typecheckers, linters, package verification
  /^(?:(?:npx|pnpm(?:\s+exec)?|yarn|bunx?)\s+)?(?:vitest|jest|mocha|ava|tap|playwright\s+test|cypress\s+run|tsc|eslint|oxlint|biome\s+check|publint|attw)(?:\s|$)/i,
  /^node\s+(?:[^\n]*\s)?--test(?:\s|$)/i,
  /^(?:(?:npx|pnpm(?:\s+exec)?|yarn|bunx?)\s+)?prettier\s+(?:[^\n]*\s)?--check(?:\s|$)/i,
  /^(?:pnpm|npm|yarn|bun)(?:\s+(?:--filter(?:=|\s+)\S+|--dir(?:=|\s+)\S+|-C\s+\S+|-r|--workspace-root|--silent|-s))*\s+(?:run\s+)?(?:test(?:[:\w-]*)?|typecheck(?:[:\w-]*)?|build(?:[:\w-]*)?|lint(?:[:\w-]*)?|check(?:[:\w-]*)?|verify(?:[:\w-]*)?|audit(?:[:\w-]*)?)(?:\s|$)/i,
  // Python
  /^(?:(?:uv\s+run|poetry\s+run|pipenv\s+run)\s+)?(?:pytest|py\.test|mypy|pyright|ruff\s+check|flake8|tox|nox)(?:\s|$)/i,
  /^python[23]?(?:\.\d+)?\s+-m\s+(?:pytest|unittest|mypy|ruff)(?:\s|$)/i,
  // Rust
  /^cargo\s+(?:test|check|clippy|build|nextest)(?:\s|$)/i,
  // Go
  /^go\s+(?:test|vet|build)(?:\s|$)/i,
  /^golangci-lint\s+run(?:\s|$)/i,
  // JVM / .NET / Ruby / PHP / Swift / C/C++ / Task runners
  /^(?:\.\/)?(?:mvnw?|gradlew?)\s+(?:[^\n]*\s)?(?:test|check|verify|build)(?:\s|$)/i,
  /^dotnet\s+(?:test|build)(?:\s|$)/i,
  /^(?:bundle\s+exec\s+)?(?:rspec|rake\s+test|minitest|phpunit|phpstan|psalm)(?:\s|$)/i,
  /^swift\s+(?:test|build)(?:\s|$)/i,
  /^(?:ctest|make\s+(?:test|check|build)|just\s+(?:test|check|build))(?:\s|$)/i,
  // Security / secret scanners
  /^(?:gitleaks|semgrep)(?:\s|$)/i,
];

/** Patterns that indicate a test runner's real summary line in stdout/stderr. */
const SUMMARY_LINE_PATTERNS: RegExp[] = [
  /^\s*(?:Tests?|Test Files?)\s+\d+/i,
  /^\s*Tests?:\s+\d+/i,
  /^\s*\d+\s+(?:passed|failed|passing|failing)\b/i,
  /^\s*(?:PASS|FAIL)\s+\S/,
  /^\s*test result:\s+(?:ok|FAILED)\./i,
  /^\s*(?:ok|FAIL)\s+\S+\s+(?:\d|\[)/,
  /^\s*=+\s*.*\b(?:passed|failed|error)\b.*=+\s*$/i,
  /^\s*Found\s+\d+\s+errors?\b/i,
  /^\s*Scale check clean\./i,
  /^\s*No typed-in model names\./i,
  /^\s*error\s+TS\d+:/i,
];

export interface ExtractVerificationRunsOptions {
  /** Maximum entries to return (newest kept). Defaults to 10. */
  maxEntries?: number;
  /** Scrub secrets from commands, summaries, and excerpts. Defaults to true. */
  redact?: boolean;
}

const ENV_ASSIGN_ARG_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_SEGMENT_RE =
  /&&|\|\||[;\r\n|]|((?:\\[\s\S]|\\$|'[^']*(?:'|$)|"(?:\\[\s\S]|\\$|[^"\\])*(?:"|$)|&(?!&)|[^\\'"&|;\r\n])+)/g;

/** Quote-aware fallback splitter when tree-sitter is unavailable or refuses a complex shell line. */
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  for (const match of command.matchAll(SHELL_SEGMENT_RE)) {
    const trimmed = match[1]?.trim();
    if (trimmed) segments.push(trimmed);
  }
  return segments;
}

const INFO_ONLY_FLAG_RE = /(?:^|\s)(?:--version|--help|-V|-h)(?:\s|$)/;

function matchesVerificationText(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed || INFO_ONLY_FLAG_RE.test(trimmed)) return false;
  // Strip leading env assignments (e.g. `CI=1 NODE_ENV=test pnpm test`).
  const withoutEnv = trimmed.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+)+/, "");
  return VERIFICATION_PATTERNS.some((re) => re.test(withoutEnv));
}

function matchesParsedArgv(rawArgv: string[]): boolean {
  const words = rawArgv;
  let start = 0;
  while (start < words.length && ENV_ASSIGN_ARG_RE.test(words[start]!)) start++;
  const cmdWords = words.slice(start);
  if (cmdWords.length === 0) return false;
  if (cmdWords.some((w) => w === "--version" || w === "-V" || w === "--help" || w === "-h")) return false;
  const formatted = cmdWords.map((word, idx) =>
    idx > 0 && /\s/.test(word) ? JSON.stringify(word.replace(/\s+/g, "_")) : word,
  );
  return VERIFICATION_PATTERNS.some((re) => re.test(formatted.join(" ")));
}

const EXIT_MASKING_FALLBACK_RE = /^(?:true|:|echo|printf)\b/i;

/** True when a shell command invokes a real test, typecheck, lint, or build verification runner without masking failures. */
export function isVerificationCommand(command: string): boolean {
  const cleaned = stripVTControlCharacters(command).trim();
  if (!cleaned) return false;
  const parsed = splitLine(cleaned, "posix");
  if (!parsed.unclosed && parsed.segments.length > 0) {
    let lastMatchIdx = -1;
    for (let i = 0; i < parsed.segments.length; i++) {
      if (matchesParsedArgv(parsed.segments[i]!.argv)) lastMatchIdx = i;
    }
    if (lastMatchIdx < 0) return false;
    // Reject commands that mask a failing verification exit code with `|| true`, `; echo ok`, etc.
    for (let i = lastMatchIdx + 1; i < parsed.segments.length; i++) {
      const seg = parsed.segments[i]!;
      if (seg.before === "||" || seg.before === ";") return false;
      if (seg.before === "|") {
        const bin = (seg.argv[0] ?? "").toLowerCase();
        if (EXIT_MASKING_FALLBACK_RE.test(bin)) return false;
      }
    }
    return true;
  }
  const parts = splitShellSegments(cleaned);
  let lastMatchIdx = -1;
  for (let i = 0; i < parts.length; i++) {
    if (matchesVerificationText(parts[i]!)) lastMatchIdx = i;
  }
  if (lastMatchIdx < 0) return false;
  if (/\|\|\s*(?:true|:|echo|printf)\b/i.test(cleaned)) return false;
  if (lastMatchIdx < parts.length - 1 && /;\s*[^;&|]+$/.test(cleaned)) return false;
  return true;
}

function extractCommandFromPayload(payload: Record<string, unknown>): string {
  const inputObj = toolInputObject(payload);
  const raw = firstNonEmptyString(payload.command, inputObj?.command, inputObj?.cmd, payload.detail);
  return raw ? raw.replace(/\s+/g, " ").trim() : "";
}

function extractRawOutput(payload: Record<string, unknown>, parsed: Record<string, unknown> | undefined): string {
  if (parsed) {
    const parts = [parsed.stdout, parsed.stderr, parsed.output, parsed.error, parsed.message].filter(
      (v): v is string => typeof v === "string" && v.trim().length > 0,
    );
    if (parts.length > 0) return parts.join("\n");
  }
  if (typeof payload.output === "string") return payload.output;
  if (typeof payload.error === "string") return payload.error;
  return "";
}

function extractExitCode(
  payload: Record<string, unknown>,
  parsed: Record<string, unknown> | undefined,
  rawOutput: string,
): number {
  if (typeof payload.exitCode === "number" && Number.isInteger(payload.exitCode)) return payload.exitCode;
  if (typeof parsed?.exitCode === "number" && Number.isInteger(parsed.exitCode)) return parsed.exitCode;
  const reportedFailure = parsed?.ok === false || payload.isError === true || payload.status === "failed";
  const bracketMatch = rawOutput.match(/\[exit code\s+(-?\d+)\]/i);
  if (bracketMatch) {
    const code = Number.parseInt(bracketMatch[1]!, 10);
    if (!reportedFailure || code !== 0) return code;
  }
  const lineMatch = rawOutput.match(/(?:^|\n)exit code[:\s]+(-?\d+)\b/i);
  if (lineMatch) {
    const code = Number.parseInt(lineMatch[1]!, 10);
    if (!reportedFailure || code !== 0) return code;
  }
  const exitedMatch = rawOutput.match(/\bexited with (?:code\s+)?(-?\d+)\b/i);
  if (exitedMatch) {
    const code = Number.parseInt(exitedMatch[1]!, 10);
    if (!reportedFailure || code !== 0) return code;
  }
  if (reportedFailure) return 1;
  return 0;
}

function summarizeVerificationOutput(cleanOutput: string, exitCode: number): string {
  const status: VerificationStatus = exitCode === 0 ? "passed" : "failed";
  const lines = cleanOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !EXIT_ONLY_RE.test(line));

  if (lines.length === 0) {
    return status === "passed" ? "Passed (exit 0)" : `Failed (exit ${exitCode})`;
  }

  // Prefer genuine test-runner summary lines (often near the bottom of output).
  const summaryLines = lines.filter((line) => SUMMARY_LINE_PATTERNS.some((re) => re.test(line)));
  if (summaryLines.length > 0) {
    // Combine up to 2 distinct trailing summary lines (e.g., Vitest "Test Files" + "Tests").
    const picked = [...new Set(summaryLines.slice(-2))];
    return capLine(picked.join("; "), 180);
  }

  if (status === "failed") {
    const meaningful = lines.filter((line) => !STACK_FRAME_RE.test(line));
    const pool = meaningful.length > 0 ? meaningful : lines;
    const errLine = pool.find((line) => ERROR_LINE_RE.test(line)) ?? pool.at(-1)!;
    return capLine(`Failed (exit ${exitCode}): ${errLine}`, 180);
  }

  const last = lines.at(-1)!;
  return capLine(last.length <= 120 ? last : `Passed (exit 0)`, 180);
}

function excerptVerificationOutput(cleanOutput: string, exitCode: number, maxChars = 600): string {
  const trimmed = cleanOutput.trim();
  if (!trimmed) return "";
  if (trimmed.length <= maxChars) return trimmed;
  // For failing runs, the tail usually holds the assertion failure and summary.
  if (exitCode !== 0) {
    return `…\n${trimmed.slice(-(maxChars - 2))}`;
  }
  return `${trimmed.slice(0, maxChars - 2)}\n…`;
}

/** Ensures a `VerificationEntry` always has canonical `status` and `recordedAt` fields aligned with `exitCode` and `at`. */
export function normalizeVerificationEntry(entry: VerificationEntry): VerificationEntry {
  const status: VerificationStatus = entry.exitCode === 0 ? "passed" : "failed";
  const at = entry.at || entry.recordedAt || new Date().toISOString();
  return {
    ...entry,
    status,
    at,
    recordedAt: entry.recordedAt ?? at,
  };
}

/**
 * Extracts structured, grounded test & verification runs strictly from completed shell `tool_event` records.
 * Never fabricates runs from assistant prose, and ignores running, interrupted, or permission-refused tool calls.
 */
export function extractVerificationRuns(
  events: ThreadEvent[],
  opts: ExtractVerificationRunsOptions = {},
): VerificationEntry[] {
  const maxEntries = opts.maxEntries ?? 10;
  if (maxEntries <= 0) return [];
  const shouldRedact = opts.redact !== false;
  const clean = (text: string): string => cleanToolText(text, shouldRedact);

  const runs: VerificationEntry[] = [];

  for (const event of events) {
    if (event.type !== "tool_event") continue;
    const payload = event.payload;

    // Skip commands that never finished or were blocked by the permission gate.
    if (
      payload.status === "running" ||
      payload.status === "interrupted" ||
      payload.status === "refused" ||
      isRefusedToolPayload(payload)
    ) {
      continue;
    }

    const toolName = toolNameFromPayload(payload);
    if (!toolName || !runsCommand(toolName)) continue;

    const command = clean(extractCommandFromPayload(payload));
    if (!command || !isVerificationCommand(command)) continue;

    const parsed = parseJsonObject(payload.output);
    if (isRefusedToolPayload(payload, parsed)) continue;

    const rawOutput = extractRawOutput(payload, parsed);
    const cleanOutput = clean(rawOutput);
    const exitCode = extractExitCode(payload, parsed, rawOutput);
    const status: VerificationStatus = exitCode === 0 ? "passed" : "failed";
    const summary = summarizeVerificationOutput(cleanOutput, exitCode);
    const excerpt = excerptVerificationOutput(cleanOutput, exitCode, 600);
    const recordedAt = event.createdAt || new Date().toISOString();

    // Collapse identical back-to-back runs of the same command with the same exit code and summary.
    const prev = runs.at(-1);
    if (prev && prev.command === command && prev.exitCode === exitCode && prev.summary === summary) {
      runs[runs.length - 1] = { command, exitCode, status, summary, excerpt, at: recordedAt, recordedAt };
    } else {
      runs.push({ command, exitCode, status, summary, excerpt, at: recordedAt, recordedAt });
    }
  }

  return runs.slice(-maxEntries);
}
