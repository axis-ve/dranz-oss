import crypto from "node:crypto";
import path from "node:path";
import { configuredRepoHooksPaths } from "@dranz-oss/handoff/git";
import {
  checkCommand,
  commandOf,
  defaultShell,
  effectiveMode,
  evaluatePermission,
  findSensitivePath,
  gateReady,
  loadRepoPolicy,
  matchesPathPattern,
  physicalPath,
  readRegularFileInside,
  runsCommand,
  showHidden,
  strictestMode,
  type CommandShell,
} from "@dranz-oss/handoff/permissions";
import type {
  ApprovalDecision,
  ApprovalRequest,
  GrantRecord,
  PermissionMode,
  PolicyApprovalCheck,
  PolicyEvaluation,
  PrivacyTier,
  ProviderId,
  ProviderPrivacyContext,
  ProviderTurnCallbacks,
  RefusedBy,
} from "@dranz-oss/protocol";
import { commandFromFolder, fromFolder, jsonFromFolder, movePath } from "./copy-paths.js";
import { CONTROL_FILES_AND_DIRS } from "./sandbox-tools.js";
import type { WallNetworkRequest } from "./wall-proxy.js";
import type { ActiveToolTracker, IdleWatchdog } from "./watchdog.js";

const ALLOW_ONCE = "allow_once";
const ALLOW_BRANCH = "allow_branch";
const MAX_APPROVAL_CHARS = 2 * 1024 * 1024;
const MAX_TOOL_OUTPUT_CHARS = 24 * 1024;
const MAX_PREVIOUS_BYTES = 256 * 1024;
const CONTROL_NAMES_LOWER = new Set<string>(CONTROL_FILES_AND_DIRS.map((name) => name.toLowerCase()));

export const clipToolOutput = (text: string): string =>
  text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n[truncated]` : text;

export const runTitle = (command: string): string =>
  `Run ${command.length > 72 ? `${command.slice(0, 71).trimEnd()}…` : command}`;

const runOf = (a: GatedAction) => (runsCommand(a.toolName) ? a.command : undefined);

export interface PermissionGateContext {
  threadId: string;
  projectId?: string;
  projectPath: string;
  policyRoot?: string;
  policyApprovals?: PolicyApprovalCheck;
  copyOf?: string;
  branch: string;
  provider: ProviderId;
  providerPrivacyCtx?: ProviderPrivacyContext;
  permissionMode: PermissionMode;
  permissionModeNow?: () => PermissionMode;
  askEveryCommand?: boolean;
  /** True ONLY when an OS sandbox wall enforces containment, credentials, control files, and denyPaths. */
  wallEnforced?: boolean;
  privacyTier?: PrivacyTier;
  grants?: GrantRecord[];
  idleWatchdog?: IdleWatchdog;
  activeTools?: ActiveToolTracker;
  signal?: AbortSignal;
  callbacks?: Pick<ProviderTurnCallbacks, "onPermissionRequest" | "onActionChecked">;
}

export interface GatedAction {
  toolName: string;
  command?: string;
  cwd?: string;
  shell?: CommandShell;
  targetPaths?: string[];
  title?: string;
  detail?: string;
  network?: boolean;
  mustAsk?: string;
  /** True when `mustAsk` comes from the project's rules, which also hold in Full access. */
  projectRule?: boolean;
  /** Other words for the answers, when "Allow once" would say the wrong thing. */
  labels?: { once: string; deny: string };
  /** True when the action explicitly requests running outside an OS sandbox (e.g. Claude `dangerouslyDisableSandbox`, Codex retry). */
  unsandboxed?: boolean;
  /** True when this action runs in an OS sandbox, in a turn where not everything does. */
  inWall?: boolean;
}

export interface GateOutcome {
  allowed: boolean;
  asked?: true;
  reason?: string;
  matchedRule?: string;
}

/** The mode of a turn at this moment: the one it started with, or a stricter one the user has chosen since. */
export const modeNow = ({ permissionMode, permissionModeNow }: Pick<PermissionGateContext, "permissionMode" | "permissionModeNow">): PermissionMode =>
  permissionModeNow ? strictestMode(permissionMode, permissionModeNow()) : permissionMode;

/** The one place an agent's action or sandboxed network host request is checked and put to a person. */
export class PermissionGate {
  private readonly ctx: PermissionGateContext;
  private readonly grants: GrantRecord[];
  private readonly allowedHosts = new Set<string>();
  private readonly approvedPaths = new Set<string>();
  private lastAsk: Promise<unknown> = Promise.resolve();

  constructor(ctx: PermissionGateContext) {
    this.ctx = ctx;
    this.grants = ctx.grants ?? [];
    for (const g of this.grants) {
      if (g.branch === ctx.branch && g.toolKind === "network" && g.scopePattern.startsWith("host:")) {
        this.allowedHosts.add(g.scopePattern.slice(5).toLowerCase());
      }
    }
  }

  private policy(): ReturnType<typeof loadRepoPolicy> {
    const { policyRoot, policyApprovals, projectPath } = this.ctx;
    return (policyRoot ? loadRepoPolicy(policyRoot, policyApprovals) : null) ?? loadRepoPolicy(projectPath, policyApprovals);
  }

  /** Whether nobody is asked now, so that what the gate allows counts as a yes. */
  get fullAccess(): boolean {
    try {
      return effectiveMode(modeNow(this.ctx), this.policy()) === "full_auto";
    } catch {
      return false;
    }
  }

  evaluate(action: GatedAction, grants = this.grants): PolicyEvaluation {
    const { ctx } = this;
    try {
      const policy = this.policy();
      const ev = evaluatePermission({
        mode: modeNow(ctx),
        privacyTier: ctx.privacyTier ?? "team_subscriptions",
        targetProvider: ctx.provider,
        ...(ctx.providerPrivacyCtx ? { targetProviderCtx: ctx.providerPrivacyCtx } : {}),
        projectPath: ctx.projectPath,
        branch: ctx.branch,
        toolName: action.toolName,
        command: action.command,
        targetPaths: action.targetPaths?.map((p) => path.resolve(ctx.projectPath, p)),
        cwd: action.cwd,
        shell: action.shell,
        wallEnforced: action.unsandboxed ? false : (action.inWall ?? ctx.wallEnforced),
        grants: ctx.copyOf
          ? grants.map((g) => ({ ...g, scopePattern: movePath(g.scopePattern, ctx.copyOf!, ctx.projectPath) }))
          : grants,
        repoPolicy: policy,
      });
      // Full access answers these too. What the project's rules block or need a yes for stays so, and a chat that stays on this computer stays there.
      const leaves = Boolean(action.network || action.unsandboxed) && ctx.privacyTier === "strict_local";
      if (ev.decision === "allow" && !action.projectRule && !leaves && effectiveMode(modeNow(ctx), policy) === "full_auto") return ev;
      if (action.network && ev.decision !== "deny") {
        const { matchedGrantId: _, grantPattern: __, ...rest } = ev;
        return {
          ...rest,
          decision: "ask",
          risk: rest.risk === "low" ? "medium" : rest.risk,
          reason: "This command can reach the internet.",
        };
      }
      const mustAsk =
        action.mustAsk ??
        (ctx.askEveryCommand && runsCommand(action.toolName) ? "Every command needs a yes here." : undefined);
      if (action.unsandboxed && ev.decision !== "deny") {
        const { matchedGrantId: _, grantPattern: __, ...rest } = ev;
        return {
          ...rest,
          decision: "ask",
          risk: rest.risk === "low" ? "high" : rest.risk,
          reason: mustAsk ?? "Runs outside the OS sandbox.",
        };
      }
      return mustAsk && ev.decision === "allow" && !ev.matchedGrantId
        ? { ...ev, decision: "ask", reason: mustAsk }
        : ev;
    } catch (err) {
      return {
        decision: "deny",
        risk: "high",
        toolKind: "shell",
        reason: `Nothing may run until the project's rules file is fixed. ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  check(action: GatedAction): PolicyEvaluation {
    const ev = this.evaluate(action);
    if (ev.decision !== "ask") this.settle(action, ev);
    return ev;
  }

  async authorize(action: GatedAction, withdrawn?: AbortSignal): Promise<GateOutcome> {
    await gateReady;
    const first = this.evaluate(action);
    if (first.decision !== "ask") return this.settle(action, first);
    const turn = this.lastAsk.then(() => this.ask(action, withdrawn));
    this.lastAsk = turn.catch(() => {});
    return turn;
  }

  /** Per-website approval callback for the OS sandbox wall proxy, distinguishing "Allow once" from "Allow on branch". */
  async authorizeNetworkHostDecision(req: WallNetworkRequest): Promise<{ allowed: boolean; remember: boolean }> {
    const host = req.host.trim().toLowerCase();
    const port = req.port;
    const hostPort = `${host}:${port}`;
    const standardPort = port === 80 || port === 443;
    if (!host || this.ctx.privacyTier === "strict_local") return { allowed: false, remember: false };
    let policy = null;
    try {
      policy = this.policy();
    } catch {
      return { allowed: false, remember: false };
    }
    const effMode = effectiveMode(modeNow(this.ctx), policy);
    if (
      effMode === "full_auto" ||
      this.allowedHosts.has(hostPort) ||
      (standardPort && this.allowedHosts.has(host))
    ) {
      return { allowed: true, remember: true };
    }
    const { ctx } = this;
    const scopeKey = standardPort ? host : hostPort;
    const grant: GrantRecord = {
      id: `turn_${crypto.randomUUID()}`,
      projectId: ctx.projectId ?? "turn",
      threadId: ctx.threadId,
      branch: ctx.branch,
      toolKind: "network",
      scopePattern: `host:${scopeKey}`,
      duration: "for_project",
      createdAt: new Date().toISOString(),
    };
    const grantsBefore = this.grants.length;
    const outcome = await this.queuePrompt(
      {
        toolName: "network",
        title: `Let this command reach ${host}?`,
        detail: `Connect to ${host}:${port}`,
        target: host,
        risk: "medium",
        reason: `A command inside the sandbox tried to reach ${host}.`,
      },
      grant,
      req.signal,
    );
    // Only carry host approval across future commands/ports when the user chose "Allow on branch".
    const remember = outcome.allowed && this.grants.length > grantsBefore;
    if (remember) {
      this.allowedHosts.add(hostPort);
      if (standardPort) this.allowedHosts.add(host);
    }
    return { allowed: outcome.allowed, remember };
  }

  /** Backward-compatible boolean wrapper around `authorizeNetworkHostDecision`. */
  async authorizeNetworkHost(req: WallNetworkRequest): Promise<boolean> {
    return (await this.authorizeNetworkHostDecision(req)).allowed;
  }

  get approvedHosts(): string[] {
    return [...this.allowedHosts];
  }

  /** Canonical paths of files and enclosing control folders explicitly approved by the user during this turn. */
  get approvedControlPaths(): ReadonlySet<string> {
    return this.approvedPaths;
  }

  /**
   * The protected files that an action changes by name. A yes to it is a yes to these, for this action only, so its sandbox
   * opens them.
   */
  protectedPathsOf(action: GatedAction): string[] {
    const projectReal = physicalPath(this.ctx.projectPath);
    const isCaseInsensitive = process.platform === "darwin" || process.platform === "win32";
    const norm = (p: string) => (isCaseInsensitive ? p.toLowerCase() : p);
    const hookDirs = configuredRepoHooksPaths(projectReal).map((rel) => norm(rel));
    let policy: ReturnType<typeof loadRepoPolicy> = null;
    try {
      policy = this.policy();
    } catch { /* ignore */ }
    const approvalPatterns = policy?.requireApprovalPatterns ?? [];

    // Only what it changes by name. Never the folder it runs in, what it reads, or a folder above.
    const candidates: string[] = [];
    const cmd = runOf(action);
    if (cmd) {
      const checked = checkCommand(cmd, this.ctx.projectPath, action.cwd, action.shell ?? defaultShell());
      candidates.push(...checked.changed);
    } else if (action.targetPaths) {
      candidates.push(...action.targetPaths);
    }

    const isProtectedCandidate = (phys: string): boolean => {
      if (phys === projectReal || !phys.startsWith(projectReal + path.sep)) return false;
      const rel = path.relative(projectReal, phys).split(path.sep).join("/");
      const relNorm = norm(rel);
      const segs = rel.split("/");
      if (segs.some((seg) => seg.toLowerCase() === ".git" || CONTROL_NAMES_LOWER.has(seg.toLowerCase()))) return true;
      if (hookDirs.some((h) => relNorm === h || relNorm.startsWith(`${h}/`))) return true;
      if (approvalPatterns.some((pat) => matchesPathPattern(phys, pat, projectReal))) return true;
      return false;
    };

    return [...new Set(candidates.filter(Boolean).flatMap((raw) => [physicalPath(raw, this.ctx.projectPath), path.resolve(this.ctx.projectPath, raw)]).filter(isProtectedCandidate))];
  }

  /** Whether the person said yes to this: now, for the branch, or to everything. */
  saidYes(action: GatedAction, outcome: GateOutcome): boolean {
    return outcome.allowed && (outcome.asked === true || this.fullAccess || this.evaluate(action).matchedGrantId !== undefined);
  }

  private settle(action: GatedAction, ev: PolicyEvaluation): GateOutcome {
    return this.report(
      action.toolName,
      ev.risk,
      ev.decision === "allow" ? { allowed: true } : { allowed: false, reason: ev.reason },
    );
  }

  private report(
    toolName: string,
    risk: PolicyEvaluation["risk"],
    outcome: GateOutcome,
    refusedBy: RefusedBy = "rules",
  ): GateOutcome {
    this.ctx.callbacks?.onActionChecked?.({
      toolName,
      risk,
      allowed: outcome.allowed,
      ...(outcome.allowed ? {} : { refusedBy }),
    });
    return outcome;
  }

  private async ask(action: GatedAction, withdrawn?: AbortSignal): Promise<GateOutcome> {
    const ev = this.evaluate(action);
    if (ev.decision !== "ask") return this.settle(action, ev);
    const command = runOf(action);
    const detail = action.detail ?? command ?? ev.reason;
    if (Math.max(detail.length, command?.length ?? 0) > MAX_APPROVAL_CHARS) {
      return this.report(action.toolName, ev.risk, {
        allowed: false,
        reason: command
          ? "This command is too long for a person to check. Put it in a script file, or run it in parts."
          : "This change is too large for a person to check. Split it into smaller edits.",
      });
    }
    const grant = this.proposeGrant(action, ev);
    const desc = this.describe(action, detail);
    const outcome = await this.queuePrompt(
      {
        toolName: action.toolName,
        ...desc,
        ...this.replaced(action),
        risk: ev.risk,
        reason: this.ctx.copyOf ? fromFolder(ev.reason, this.ctx.projectPath) : ev.reason,
      },
      grant,
      withdrawn,
      ev.matchedRule,
      action.labels,
    );
    if (outcome.allowed) for (const file of this.protectedPathsOf(action)) this.approvedPaths.add(file);
    return outcome;
  }

  private async queuePrompt(
    fields: Pick<ApprovalRequest, "toolName" | "title" | "detail" | "reason"> & {
      risk: PolicyEvaluation["risk"];
    } & Partial<Pick<ApprovalRequest, "target" | "previousText">>,
    grant?: GrantRecord,
    withdrawn?: AbortSignal,
    matchedRule?: string,
    labels = { once: "Allow once", deny: "Deny" },
  ): Promise<GateOutcome> {
    const { ctx } = this;
    const askUser = ctx.callbacks?.onPermissionRequest;
    if (!askUser) {
      return this.report(
        fields.toolName,
        fields.risk,
        { allowed: false, reason: `${fields.reason} Nobody is here to approve it.` },
        "nobody",
      );
    }
    const signal = AbortSignal.any([ctx.signal, withdrawn].filter((s): s is AbortSignal => Boolean(s)));
    if (signal.aborted) return { allowed: false, reason: "The agent took this request back." };
    const request: ApprovalRequest = {
      id: `perm_${crypto.randomUUID()}`,
      threadId: ctx.threadId,
      projectPath: ctx.projectPath,
      branch: ctx.branch,
      provider: ctx.provider,
      ...fields,
      options: [
        { id: ALLOW_ONCE, label: labels.once, kind: "allow_once" },
        ...(grant ? [{ id: ALLOW_BRANCH, label: `Allow on ${ctx.branch}`, kind: "allow_always" as const }] : []),
        { id: "deny", label: labels.deny, kind: "deny" },
      ],
      ...(grant ? { grant: { toolKind: grant.toolKind, scopePattern: grant.scopePattern } } : {}),
    };
    ctx.idleWatchdog?.pause();
    ctx.activeTools?.pauseProgress();
    let onWithdraw: (() => void) | undefined;
    try {
      const dec = await Promise.race([
        askUser(request, { signal }),
        new Promise<ApprovalDecision>((resolve) => {
          onWithdraw = () => resolve({ approved: false, reason: "The agent took this request back." });
          signal.addEventListener("abort", onWithdraw, { once: true });
          if (signal.aborted) onWithdraw();
        }),
      ]);
      if (dec.approved !== true) {
        const ref = { allowed: false, reason: dec.reason ?? (dec.unanswered ? "Nobody answered this question. Nobody said no to it either." : "The user said no.") };
        return signal.aborted ? ref : this.report(fields.toolName, fields.risk, ref, dec.refusedBy ?? (dec.unanswered ? "nobody" : "person"));
      }
      if (grant && dec.optionId === ALLOW_BRANCH) this.grants.push(grant);
      const policyWriteRule = matchedRule?.startsWith("requireApprovalPatterns:") ? matchedRule : undefined;
      return this.report(fields.toolName, fields.risk, {
        allowed: true,
        asked: true,
        ...(policyWriteRule ? { matchedRule: policyWriteRule } : {}),
      });
    } catch (err) {
      return this.report(
        fields.toolName,
        fields.risk,
        { allowed: false, reason: err instanceof Error ? err.message : String(err) },
        "nobody",
      );
    } finally {
      if (onWithdraw) signal.removeEventListener("abort", onWithdraw);
      ctx.activeTools?.resumeProgress();
      ctx.idleWatchdog?.resume();
    }
  }

  private replaced({ toolName, targetPaths }: GatedAction): Pick<ApprovalRequest, "previousText"> {
    if (!/^write(_?file)?$/i.test(toolName) || targetPaths?.length !== 1) return {};
    const file = path.resolve(this.ctx.projectPath, targetPaths[0]!);
    if (findSensitivePath(file)) return {};
    try {
      const text = readRegularFileInside(this.ctx.projectPath, file, MAX_PREVIOUS_BYTES).toString("utf8");
      return text.includes("\0") ? {} : { previousText: text };
    } catch (err) {
      return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? { previousText: "" } : {};
    }
  }

  private describe(action: GatedAction, detail: string): Pick<ApprovalRequest, "title" | "detail" | "target"> {
    const { copyOf, projectPath } = this.ctx;
    const seen = (f: string) => {
      const r = path.relative(projectPath, path.resolve(projectPath, f));
      return !r ? "." : r.startsWith("..") || path.isAbsolute(r) ? f : r.split(path.sep).join("/");
    };
    const run = runOf(action);
    const cmd = run && showHidden(copyOf ? commandFromFolder(run, projectPath) : run);
    const rawTarget = cmd ?? action.targetPaths?.map(seen).join(", ");
    const target = rawTarget ? showHidden(rawTarget) : undefined;
    const lines = (t: string) => showHidden(t.replaceAll("\r\n", "\n"));
    const rawDetail = !cmd
      ? lines(detail)
      : detail.includes(run!)
        ? detail.replace(run!, () => cmd)
        : `${cmd}\n\n${lines(detail)}`;
    const words = {
      title: showHidden(cmd ? `${runTitle(cmd)}${action.network ? " with internet access" : ""}` : (action.title ?? action.toolName)),
      detail: rawDetail,
      ...(target ? { target } : {}),
    };
    return copyOf
      ? {
          ...words,
          title: showHidden(fromFolder(words.title, projectPath)),
          detail: cmd ? words.detail : lines(jsonFromFolder(detail, projectPath)),
        }
      : words;
  }

  private proposeGrant(action: GatedAction, ev: PolicyEvaluation): GrantRecord | undefined {
    const onlyPath = action.targetPaths?.length === 1 ? action.targetPaths[0] : undefined;
    const whole = commandOf(action) || (onlyPath && path.resolve(this.ctx.projectPath, onlyPath));
    if (!whole || action.toolName.toLowerCase().startsWith("mcp__")) return undefined;
    const { copyOf, projectPath, projectId = "turn", threadId, branch } = this.ctx;
    const build = (pat: string): GrantRecord => ({
      id: `turn_${crypto.randomUUID()}`,
      projectId,
      threadId,
      branch,
      toolKind: ev.toolKind,
      scopePattern: copyOf ? movePath(pat, projectPath, copyOf) : pat,
      duration: "for_project",
      createdAt: new Date().toISOString(),
    });
    return [...(ev.grantPattern ? [ev.grantPattern] : []), whole]
      .map(build)
      .find((g) => this.evaluate(action, [...this.grants, g]).decision === "allow");
  }
}
