import fs from "node:fs";
import path from "node:path";
import { createContext, runInContext, Script } from "node:vm";
import { effectiveMode, findSensitivePath, isDeniedPath, loadRepoPolicy, openRegularFile, openRegularFileInside, physicalPath, readRegularFileInside, staysInside, writeRegularFileInside } from "@dranz-oss/handoff/permissions";
import type { ComputerKind, ProviderTurnCallbacks } from "@dranz-oss/protocol";
import { pathInProject } from "./copy-paths.js";
import { executeInComputer, NEEDED_NETWORK, stoppedAtFile } from "./computer.js";
import type { McpToolBridge } from "./mcp-client.js";
import { ruleQuestion } from "@dranz-oss/handoff/context";
import { ruleProposedBy, runMemoryTool, type MemoryToolCallbacks } from "./memory-tools.js";
import { type GatedAction, modeNow, PermissionGate, type PermissionGateContext, runTitle } from "./permission-gate.js";
import { redactToolOutputForCloud } from "./prompt.js";
import { readFileLines } from "./read-lines.js";
import { wallRulesFromPolicy } from "./wall.js";
import { ActiveToolTracker } from "./watchdog.js";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".next", ".turbo", "coverage"]);
const MAX_READ_LINES = 400;
const MAX_READ_BYTES = 32 * 1024;
const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const MAX_SHELL_BYTES = 24 * 1024;

/** Opens a file that a person agreed to. It has to be the one they were asked about, also when it was reached through a link. */
function openApproved(filePath: string, approvedReal: string | undefined): number {
  return openRegularFile(filePath, (real) => {
    if (real !== approvedReal) throw new Error(`Refusing path whose link target changed after approval: ${path.basename(filePath)}`);
  });
}

/** The whole text of a file to edit. */
function readForEdit(fd: number, filePath: string): string {
  try {
    if (fs.fstatSync(fd).size > MAX_EDIT_BYTES) throw new Error(`File exceeds ${MAX_EDIT_BYTES / (1024 * 1024)} MB limit: ${path.basename(filePath)}`);
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** Writes a regular non-FIFO file with `O_NONBLOCK` after interactive approval. */
function writeRegularNonBlocking(filePath: string, content: string): void {
  const nonBlock = typeof fs.constants.O_NONBLOCK === "number" ? fs.constants.O_NONBLOCK : 0;
  const existing = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error(`Refusing non-regular file: ${path.basename(filePath)}`);
  const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | nonBlock, 0o644);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`Refusing non-regular file: ${path.basename(filePath)}`);
    fs.writeFileSync(fd, content, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function resolveTargetPath(projectPath: string, rawPath?: string): string {
  const root = path.resolve(projectPath);
  if (!rawPath || !rawPath.trim()) return root;
  return path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath);
}

/** Checked again right before the file is touched: a link may have changed since the permission check. */
function assertContained(
  ctx: ToolExecutionContext,
  target: string,
  authorizedReal?: string,
  asked?: boolean,
): { ok: true } | { ok: false; reason: string } {
  const currentReal = physicalPath(target);
  if (authorizedReal !== undefined && currentReal !== authorizedReal) {
    return { ok: false, reason: `Refusing path whose link target changed after approval: ${path.basename(target)}` };
  }
  if (staysInside(ctx.projectPath, target) || asked) return { ok: true };
  return { ok: false, reason: `Refusing to follow a path that leaves the project: ${path.basename(target)}` };
}

const MAX_REGEX_CHARS = 1_000;
const MAX_REGEX_MS = 2_000;

function regexSearch(query: string): (lines: string[]) => number[] {
  if (query.length > MAX_REGEX_CHARS) throw new Error("That pattern is too long.");
  const context = createContext({ lines: [] as string[] });
  runInContext(`re = new RegExp(${JSON.stringify(query)}, "i")`, context);
  const script = new Script("lines.flatMap((line, i) => (re.test(line) ? [i] : []))");
  let left = MAX_REGEX_MS;
  return (lines) => {
    const started = performance.now();
    context.lines = lines;
    try {
      return [...(script.runInContext(context, { timeout: Math.max(1, Math.ceil(left)) }) as number[])];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw err;
      throw new Error("That pattern takes too long. Try a simpler one.");
    } finally {
      left -= performance.now() - started;
    }
  };
}

function compactDiff(relPath: string, before: string, after: string): string {
  const oldLines = before.split(/\r?\n/), newLines = after.split(/\r?\n/);
  let prefix = 0, suffix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
  const ctxStart = Math.max(0, prefix - 2);
  const oldEnd = Math.min(oldLines.length, oldLines.length - suffix + 2);
  const newEnd = Math.min(newLines.length, newLines.length - suffix + 2);
  return [
    `--- a/${relPath}`, `+++ b/${relPath}`, `@@ -${ctxStart + 1},${oldEnd - ctxStart} +${ctxStart + 1},${newEnd - ctxStart} @@`,
    ...oldLines.slice(ctxStart, prefix).map((l) => ` ${l}`),
    ...oldLines.slice(prefix, oldLines.length - suffix).map((l) => `-${l}`),
    ...newLines.slice(prefix, newLines.length - suffix).map((l) => `+${l}`),
    ...oldLines.slice(oldLines.length - suffix, oldLines.length - suffix + Math.min(2, suffix)).map((l) => ` ${l}`),
  ].join("\n");
}

/** Where a tool runs, and with which permissions. */
export interface ToolExecutionContext extends PermissionGateContext, MemoryToolCallbacks {
  computer?: { kind: ComputerKind; id?: string };
  mcpBridge?: McpToolBridge;
  /** Optional shared per-turn PermissionGate so approved network hosts and branch grants persist across tool calls. */
  gate?: PermissionGate;
  /** Redact secrets from tool outputs BEFORE firing onToolResult or returning to the model. */
  redactToolOutput?: boolean;
  callbacks?: ProviderTurnCallbacks;
  heartbeatIntervalMs?: number;
}

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
  isError: boolean;
  denied?: boolean;
}

/** Larger files are mostly data, and would fill the answer. */
const MAX_SEARCHED_BYTES = 512 * 1024;

/** Judged by how it starts, as Git does. Pictures and databases hold no text that a search misses. */
function isBinary(root: string, file: string): boolean {
  try {
    const fd = openRegularFileInside(root, file);
    try {
      const start = Buffer.alloc(8_000);
      return start.subarray(0, fs.readSync(fd, start, 0, start.length, 0)).includes(0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function searchDirectory(root: string, query: string, useRegex: boolean, maxResults: number, mayRead: (file: string) => boolean) {
  const needle = query.toLowerCase();
  const hits = useRegex ? regexSearch(query) : (lines: string[]) => lines.flatMap((line, i) => (line.toLowerCase().includes(needle) ? [i] : []));
  const matches: Array<{ file: string; line: number; text: string }> = [];
  let truncated = false, skipped = 0;
  const scan = (dir: string) => {
    if (truncated || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (truncated) break;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && entry.name !== ".ssh") scan(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (findSensitivePath(`/${rel}`) || !mayRead(full)) continue;
      let buf: Buffer;
      try { buf = readRegularFileInside(root, full, MAX_SEARCHED_BYTES); } catch { if (!isBinary(root, full)) skipped++; continue; }
      if (buf.includes(0)) continue;
      const lines = buf.toString("utf8").split(/\r?\n/);
      const found = hits(lines), room = maxResults - matches.length;
      truncated = found.length > room;
      for (const i of found.slice(0, room)) matches.push({ file: rel, line: i + 1, text: lines[i]!.trim().slice(0, 180) });
    }
  };
  scan(root);
  return { matches, truncated, skipped };
}

/** Computers that enforce an OS sandbox wall. */
export const isSandbox = (kind?: ComputerKind): boolean => kind === "seatbelt" || kind === "bwrap" || kind === "docker";

const ASKS_TO: Record<string, string> = { read_file: "Read", list_files: "List", search_files: "Search", write_file: "Write", edit_file: "Edit" };

/** Runs one of the built-in coding tools, after the permission gate has agreed. */
export async function executeLocalTool(ctx: ToolExecutionContext, callId: string, toolName: string, rawArgs: unknown): Promise<ToolExecutionResult> {
  const finish = (res: ToolExecutionResult): ToolExecutionResult => {
    const output = ctx.redactToolOutput ? redactToolOutputForCloud(res.output) : res.output;
    const out = output === res.output ? res : { ...res, output };
    ctx.callbacks?.onToolResult?.({ id: callId, name: toolName, output: out.output, isError: out.isError });
    return out;
  };
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === "string") {
    try { args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {}; }
    catch { return finish({ ok: false, isError: true, output: JSON.stringify({ ok: false, error: `Invalid JSON arguments for ${toolName}` }) }); }
  } else if (rawArgs && typeof rawArgs === "object") {
    args = rawArgs as Record<string, unknown>;
  }

  ctx.callbacks?.onToolCall?.({ id: callId, name: toolName, input: args });
  const fail = (error: string, denied = false) => {
    if (denied) ctx.callbacks?.onActionChecked?.({ toolName, risk: "high", allowed: false, refusedBy: "rules" });
    return finish({ ok: false, isError: true, ...(denied ? { denied: true } : {}), output: JSON.stringify({ ok: false, ...(denied ? { denied: true } : {}), error }) });
  };
  const okJson = (payload: Record<string, unknown>) => finish({ ok: true, isError: false, output: JSON.stringify({ ok: true, ...payload }) });

  const wallEnforced = ctx.wallEnforced ?? isSandbox(ctx.computer?.kind);
  const gate = ctx.gate ?? new PermissionGate({ ...ctx, wallEnforced });
  const loadPolicy = () => (ctx.policyRoot ? loadRepoPolicy(ctx.policyRoot, ctx.policyApprovals) : null) ?? loadRepoPolicy(ctx.projectPath, ctx.policyApprovals);

  const isMemoryTool = toolName === "remember_preference" || toolName === "recall_memory" || toolName === "search_conversation" || toolName === "forget_memory";
  if (isMemoryTool) {
    const policy = loadPolicy();
    const effective = effectiveMode(modeNow(ctx), policy);
    const sensitiveMemWrite =
      effective === "ask" &&
      ((toolName === "remember_preference" && args.scope === "global" && Boolean(ctx.onRememberPreference)) ||
        (toolName === "forget_memory" && Boolean(ctx.onForgetMemory)));
    // That question says all there is to say. Where nobody is asked, as in Full access, it stays a suggestion.
    const rule = ctx.callbacks?.onPermissionRequest ? ruleProposedBy(ctx, toolName, args) : undefined;
    const question = rule && ruleQuestion(rule);
    const memAuth = await gate.authorize(question ? { toolName, title: question.title, detail: question.detail, labels: question.labels, mustAsk: question.reason } : {
      toolName,
      title: `${toolName} (${typeof args.key === "string" ? args.key : typeof args.idOrKey === "string" ? args.idOrKey : "memory"})`,
      detail: JSON.stringify(args, null, 2),
      ...(sensitiveMemWrite
        ? { mustAsk: toolName === "remember_preference" ? "Saves a global memory that applies across every project." : "Removes a saved memory." }
        : {}),
    });
    if (!memAuth.allowed) {
      return finish({ ok: false, isError: true, denied: true, output: JSON.stringify({ ok: false, denied: true, reason: memAuth.reason ?? "Permission denied" }) });
    }
    const memoryResult = await runMemoryTool(ctx, toolName, args, memAuth.asked ? rule : undefined);
    if (memoryResult) return finish({ ...memoryResult, output: JSON.stringify(memoryResult.output) });
  }

  const given = typeof args.command === "string" ? args.command : undefined;
  const command = toolName === "run_shell" ? given : undefined;
  const rawPath = typeof args.path === "string" ? args.path : undefined;
  const resolvedPath = rawPath !== undefined ? resolveTargetPath(ctx.projectPath, rawPath) : undefined;
  const network = command !== undefined && args.network === true && isSandbox(ctx.computer?.kind);
  if (network && ctx.privacyTier === "strict_local") return fail("This thread stays on this computer, so its commands have no internet. Do it without.", true);
  const authorizedReal = resolvedPath !== undefined ? physicalPath(resolvedPath) : undefined;
  const action: GatedAction = {
    toolName, command: given, ...(network ? { network } : {}),
    ...(ctx.computer && ctx.computer.kind !== "host" ? { shell: "posix" as const } : {}),
    ...(resolvedPath ? { targetPaths: [resolvedPath] } : {}),
    title: command ? runTitle(command) : resolvedPath && ASKS_TO[toolName] ? `${ASKS_TO[toolName]} ${pathInProject(resolvedPath, ctx.projectPath)}` : `${toolName} ${resolvedPath ?? ""}`.trim(),
    detail: command ?? JSON.stringify(args, null, 2),
  };
  const auth = await gate.authorize(action);
  if (!auth.allowed) {
    return finish({ ok: false, isError: true, denied: true, output: JSON.stringify({ ok: false, denied: true, reason: auth.reason ?? "Permission denied" }) });
  }

  const open = auth.asked || gate.fullAccess; // A yes also opens what lies outside the project, or may hold keys.
  const relPath = (target: string) => path.relative(ctx.projectPath, target) || path.basename(target);
  const target = resolvedPath ?? path.resolve(ctx.projectPath);

  try {
    switch (toolName) {
      case "read_file": {
        const rel = path.relative(ctx.projectPath, target).split(path.sep).join("/");
        if (!open && findSensitivePath(rel.startsWith("..") ? target : `/${rel}`)) return fail(`Refusing direct read of sensitive file: ${path.basename(target)}`, true);
        const contained = assertContained(ctx, target, authorizedReal, open);
        if (!contained.ok) return fail(contained.reason, true);
        if (!fs.existsSync(target)) return fail(`File not found: ${rawPath}`);
        if (fs.statSync(target).isDirectory()) return fail(`Path is a directory: ${rawPath}`);
        const from = Math.max(1, Math.floor(Number(args.startLine ?? 1)) || 1);
        const to = Math.min(Math.floor(Number(args.endLine)) || Infinity, from + MAX_READ_LINES - 1);
        const fd = open ? openApproved(target, authorizedReal) : openRegularFileInside(ctx.projectPath, target);
        try {
          const { text, ...lines } = await readFileLines(fd, { from, to, maxBytes: MAX_READ_BYTES, signal: ctx.signal });
          return okJson({ path: relPath(target), startLine: from, ...lines, content: text });
        } finally {
          fs.closeSync(fd);
        }
      }
      case "list_files": {
        const contained = assertContained(ctx, target, authorizedReal, open);
        if (!contained.ok) return fail(contained.reason, true);
        const policy = loadPolicy();
        const maxDepth = Math.min(8, Math.max(1, Number(args.maxDepth ?? 4) || 4));
        const files: string[] = [];
        const walk = (dir: string, depth: number) => {
          if (depth > maxDepth || files.length >= 250 || !fs.existsSync(dir)) return;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (files.length >= 250) break;
            if (entry.isSymbolicLink()) continue;
            const full = path.join(dir, entry.name);
            if (!open && !staysInside(ctx.projectPath, full)) continue;
            if (entry.isDirectory()) {
              if (!SKIP_DIRS.has(entry.name) && !isDeniedPath(policy, ctx.projectPath, full)) walk(full, depth + 1);
            } else if (entry.isFile() && !isDeniedPath(policy, ctx.projectPath, full)) {
              files.push(path.relative(ctx.projectPath, full));
            }
          }
        };
        walk(target, 1);
        return okJson({ count: files.length, truncated: files.length >= 250, files: files.sort() });
      }
      case "search_files": {
        const query = typeof args.query === "string" ? args.query : "";
        if (!query) return fail("query is required");
        const policy = loadPolicy();
        const limit = Math.min(60, Math.max(1, Number(args.maxResults ?? 40) || 40));
        const { matches, truncated, skipped } = searchDirectory(ctx.projectPath, query, Boolean(args.regex), limit, (file) => !isDeniedPath(policy, ctx.projectPath, file));
        return okJson({
          count: matches.length, truncated, skippedFiles: skipped,
          ...(skipped > 0 ? { skippedBecause: "They are larger than 512 KB or cannot be read. Look in them with a command." } : {}),
          matches,
        });
      }
      case "edit_file": {
        const needle = typeof args.target === "string" ? args.target : "";
        const replacement = typeof args.replacement === "string" ? args.replacement : "";
        const contained = assertContained(ctx, target, authorizedReal, open);
        if (!contained.ok) return fail(contained.reason, true);
        if (!fs.existsSync(target)) return fail(`File not found: ${rawPath}`);
        if (!needle) return fail("target snippet is required");
        const before = readForEdit(open ? openApproved(target, authorizedReal) : openRegularFileInside(ctx.projectPath, target), target);
        const firstIdx = before.indexOf(needle);
        if (firstIdx < 0) return fail("Target snippet not found in file");
        if (before.indexOf(needle, firstIdx + 1) >= 0) return fail("Target snippet matches multiple places; provide more context");
        const after = before.slice(0, firstIdx) + replacement + before.slice(firstIdx + needle.length);
        const containedBeforeWrite = assertContained(ctx, target, authorizedReal, open);
        if (!containedBeforeWrite.ok) return fail(containedBeforeWrite.reason, true);
        if (!open) writeRegularFileInside(ctx.projectPath, target, after);
        else writeRegularNonBlocking(target, after);
        return finish({ ok: true, isError: false, output: compactDiff(relPath(target), before, after) });
      }
      case "write_file": {
        const contained = assertContained(ctx, target, authorizedReal, open);
        if (!contained.ok) return fail(contained.reason, true);
        const content = typeof args.content === "string" ? args.content : "";
        if (!open) {
          writeRegularFileInside(ctx.projectPath, target, content);
        } else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const containedBeforeWrite = assertContained(ctx, target, authorizedReal, open);
          if (!containedBeforeWrite.ok) return fail(containedBeforeWrite.reason, true);
          writeRegularNonBlocking(target, content);
        }
        return okJson({ path: relPath(target), bytes: Buffer.byteLength(content, "utf8") });
      }
      case "run_shell": {
        if (!command) return fail("command is required");
        const requestedTimeout = args.timeoutMs != null ? Number(args.timeoutMs) : undefined;
        const timeoutMs = requestedTimeout !== undefined && Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.max(1_000, requestedTimeout) : undefined;
        const policy = loadPolicy();
        const rules = wallRulesFromPolicy(policy);
        const effMode = effectiveMode(modeNow(ctx), policy);
        const wallNetwork: "none" | "ask" | "full" =
          ctx.privacyTier === "strict_local" ? "none"
          : network || effMode === "full_auto" ? "full"
          : effMode === "scoped_auto" && isSandbox(ctx.computer?.kind) ? "ask"
          : "none";
        const tracker = new ActiveToolTracker({ intervalMs: ctx.heartbeatIntervalMs, onProgress: ctx.callbacks?.onToolProgress });
        tracker.start(callId, toolName);
        try {
          const res = await executeInComputer({
            computer: ctx.computer, projectPath: ctx.projectPath, command,
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            maxOutputBytes: MAX_SHELL_BYTES,
            allowNetwork: wallNetwork === "full",
            noNetwork: ctx.privacyTier === "strict_local",
            wall: (() => {
              // If the user approved ONE `requireApprovalPatterns` rule, lift ONLY that specific rule from `denyWrite`, keeping all other protected paths locked.
              const approvedRule = auth.asked && auth.matchedRule?.startsWith("requireApprovalPatterns:")
                ? auth.matchedRule.slice("requireApprovalPatterns:".length)
                : undefined;
              const remainingDenyWrite = approvedRule
                ? (rules.denyWrite ?? []).filter((p) => p !== approvedRule)
                : rules.denyWrite;
              return {
                ...(rules.denyReadWrite ? { denyReadWrite: rules.denyReadWrite } : {}),
                ...(remainingDenyWrite?.length ? { denyWrite: remainingDenyWrite } : {}),
                ...(gate.saidYes(action, auth) ? { openPaths: gate.protectedPathsOf(action) } : {}),
                network: wallNetwork,
                allowedHosts: gate.approvedHosts,
                onNetworkRequest: (r) => gate.authorizeNetworkHost(r),
              };
            })(),
            signal: ctx.signal,
          });
          const rawOut = `${res.stderr ?? ""}\n${res.stdout ?? ""}`;
          const blockedNote = res.blockedHosts?.length
            ? `The OS sandbox wall stopped this command before reaching: ${res.blockedHosts.join(", ")}. Allow the website when prompted or switch to Full access.`
            : !res.ok && wallNetwork !== "full" && isSandbox(ctx.computer?.kind) && ctx.privacyTier !== "strict_local" && NEEDED_NETWORK.test(rawOut)
              ? "The OS sandbox wall kept this command offline. If it needs a website, run it again with network: true."
              : isSandbox(ctx.computer?.kind) && /sandbox_apply: Operation not permitted/.test(rawOut)
                ? "This program starts a sandbox of its own, and that cannot run inside this one. Turn its own off, such as with `swift build --disable-sandbox --build-system native`."
              : !res.ok && isSandbox(ctx.computer?.kind) && stoppedAtFile(rawOut, ctx.computer?.kind, ctx.projectPath)
                ? "The OS sandbox wall blocked access outside the allowed project boundaries (folders outside the project, saved sign-ins, or protected Git/config files). Ask for explicit approval if this change is genuinely needed."
                : undefined;
          return finish({ ok: res.ok, isError: !res.ok, output: JSON.stringify(blockedNote ? { ...res, note: blockedNote } : res) });
        } finally {
          tracker.finish(callId);
        }
      }
      default:
        return ctx.mcpBridge?.hasTool(toolName) ? finish(await ctx.mcpBridge.callTool(toolName, args, ctx.signal)) : fail(`Unknown tool: ${toolName}`);
    }
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}
