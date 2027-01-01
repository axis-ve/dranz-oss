import path from "node:path";
import {
  isProviderAllowed,
  type DranzPolicyFile,
  type GrantRecord,
  type PermissionMode,
  type PolicyApprovalCheck,
  type PolicyEvaluation,
  type PrivacyTier,
  type ProviderId,
  type ProviderPrivacyContext,
  type ToolKind,
} from "@dranz-oss/protocol";
import { commandOf, inspectAction, runsMore, type ClassifyActionInput } from "./classify.js";
import { agentOwnDirsForProject } from "./path-scope.js";
import { findMatchingDenyPath, loadRepoPolicy, matchesCommandPattern, matchesPathPattern } from "./policy-file.js";

const MODES: PermissionMode[] = ["ask", "scoped_auto", "full_auto"];

/** The one of these that allows the least. */
export const strictestMode = (...modes: PermissionMode[]): PermissionMode => MODES.find((mode) => modes.includes(mode))!;

/** The mode that counts. A project's policy can only make it stricter. */
export const effectiveMode = (mode: PermissionMode, repoPolicy: DranzPolicyFile | null | undefined): PermissionMode =>
  strictestMode(mode, repoPolicy?.defaultMode ?? mode);

function grantMatches(
  grant: GrantRecord,
  info: {
    branch: string;
    toolKind: ToolKind;
    command?: string;
    composed: boolean;
    dangerousSubflag: boolean;
    targets: string[];
  },
): boolean {
  if (grant.branch !== info.branch || grant.toolKind !== info.toolKind) return false;
  const pat = grant.scopePattern.trim();
  if (!pat || pat === "*") return !info.dangerousSubflag;
  if (info.command) {
    if (info.dangerousSubflag && !runsMore(pat)) return false;
    return (
      info.command === pat ||
      (!info.composed && info.command.startsWith(pat) && /^\s/.test(info.command.slice(pat.length)))
    );
  }
  return (
    info.targets.length > 0 &&
    info.targets.every((target) => {
      const normalized = path.normalize(target);
      return (
        normalized === pat ||
        (normalized.startsWith(pat) && (/[\\/]$/.test(pat) || /^[\\/]/.test(normalized.slice(pat.length))))
      );
    })
  );
}

export interface EvaluatePermissionInput extends ClassifyActionInput {
  mode: PermissionMode;
  privacyTier: PrivacyTier;
  targetProvider?: ProviderId;
  targetProviderCtx?: ProviderPrivacyContext;
  branch: string;
  grants: GrantRecord[];
  repoPolicy?: DranzPolicyFile | null;
  policyApprovals?: PolicyApprovalCheck;
  /** True ONLY when an OS sandbox wall enforces project containment, credentials, control files, and denyPaths. */
  wallEnforced?: boolean;
}

/** Decides whether an action may run: privacy -> repo deny -> built-in safety asks -> repo approval/allow -> grants -> wall/mode defaults. */
export function evaluatePermission(input: EvaluatePermissionInput): PolicyEvaluation {
  const repoPolicy =
    input.repoPolicy === undefined ? loadRepoPolicy(input.projectPath, input.policyApprovals) : input.repoPolicy;
  const mode = effectiveMode(input.mode, repoPolicy);
  const walled = Boolean(input.wallEnforced);
  const allowedAgentDirs =
    input.allowedAgentDirs ??
    (mode === "full_auto" || walled ? agentOwnDirsForProject(input.projectPath, input.targetProvider) : undefined);
  const action = inspectAction({ ...input, ...(allowedAgentDirs?.length ? { allowedAgentDirs } : {}) });
  const { classification: cls, shell, targets } = action;
  const answer = (decision: PolicyEvaluation["decision"], more: Partial<PolicyEvaluation> = {}): PolicyEvaluation => ({
    decision,
    risk: cls.risk,
    toolKind: cls.toolKind,
    reason: cls.reason,
    ...more,
  });

  if (input.targetProvider && !isProviderAllowed(input.privacyTier, input.targetProvider, input.targetProviderCtx)) {
    return answer("deny", {
      risk: "high",
      reason: `This thread's privacy setting does not allow ${input.targetProvider}.`,
    });
  }

  const cmd = commandOf(input);
  const flatCmd = cmd.replace(/\\\r?\n/g, " ").replace(/\s+/g, " ");
  const subjects = [
    cmd || input.toolName,
    flatCmd,
    ...(cmd ? [] : [input.command ?? ""]),
    ...(shell?.commands ?? []).map((words) => words.join(" ")),
  ];
  const matches = (pattern: string) => subjects.some((s) => matchesCommandPattern(s, pattern, "contains"));

  if (repoPolicy) {
    const deniedPath = findMatchingDenyPath(repoPolicy, {
      targets,
      commands: shell?.commands ?? [],
      rawCommand: cmd,
      paths: action.paths,
      removes: shell?.removes ?? [],
      projectPath: input.projectPath,
      recursiveSearch: Boolean(shell?.recursiveSearch && !walled),
    });
    if (deniedPath) {
      return answer("deny", {
        risk: "high",
        matchedRule: `denyPaths:${deniedPath}`,
        reason: `The project's rules block ${deniedPath}.`,
      });
    }
    const denied = repoPolicy.denyPatterns.find(matches);
    if (denied) {
      return answer("deny", {
        risk: "high",
        matchedRule: `denyPatterns:${denied}`,
        reason: `The project's rules forbid "${denied}".`,
      });
    }
  }

  const isWalledShell = walled && Boolean(cmd) && mode !== "ask";
  if (cls.destructive) {
    return answer("ask", {
      risk: "critical",
      outsideCheckout: cls.outsideCheckout,
      destructive: true,
      matchedRule: "built_in:destructive",
    });
  }
  if (cls.publishes) {
    return answer("ask", {
      outsideCheckout: cls.outsideCheckout,
      destructive: false,
      matchedRule: "built_in:publish",
    });
  }
  if (cls.outsideCheckout) {
    return answer("ask", {
      risk: "high",
      outsideCheckout: true,
      destructive: false,
      matchedRule: "built_in:outside",
    });
  }
  if (cls.sensitivePath) {
    return answer("ask", {
      risk: "high",
      outsideCheckout: false,
      destructive: false,
      matchedRule: "built_in:credentials",
    });
  }
  if (cls.leaks) {
    return answer("ask", {
      outsideCheckout: false,
      destructive: false,
      matchedRule: "built_in:secrets",
    });
  }
  if (cls.changesRules || action.controlFile) {
    return answer("ask", {
      risk: "high",
      outsideCheckout: false,
      destructive: false,
      matchedRule: "built_in:rules",
    });
  }
  if (!isWalledShell && action.complexSyntax) {
    return answer("ask", {
      risk: "high",
      outsideCheckout: true,
      destructive: false,
      matchedRule: "built_in:outside",
      reason: action.complexSyntax,
    });
  }

  if (repoPolicy) {
    // Match command rules and file/shell write paths against requireApprovalPatterns.
    const onlyReads = shell ? shell.readOnly : cls.toolKind === "read" || cls.toolKind === "search";
    const writePaths = [...targets, ...(shell?.changed ?? []), ...(!onlyReads ? action.paths : [])];
    const execBins = (shell?.commands ?? []).map((w) => w[0]).filter((b): b is string => Boolean(b));
    const isPathOnly = (pattern: string) => {
      const trimmed = pattern.trim();
      return (
        !/\s/.test(trimmed) &&
        !/^\.\//.test(trimmed) &&
        !/^https?:\/\//i.test(trimmed) &&
        (trimmed.includes("/") || trimmed.includes("\\") || trimmed.startsWith(".") || /\.[a-z0-9]{1,8}$/i.test(trimmed))
      );
    };
    const needsApproval = repoPolicy.requireApprovalPatterns.find(
      (pattern) =>
        (!isPathOnly(pattern) && matches(pattern)) ||
        (Boolean(cmd) && execBins.some((bin) => matchesCommandPattern(bin, pattern, "exact"))) ||
        (!onlyReads && writePaths.some((target) => matchesPathPattern(target, pattern, input.projectPath))),
    );
    if (needsApproval) {
      return answer("ask", {
        risk: cls.risk === "low" ? "medium" : cls.risk,
        matchedRule: `requireApprovalPatterns:${needsApproval}`,
        reason: `The project's rules ask for approval of "${needsApproval}".`,
      });
    }
    if (action.asksInFullAuto) {
      return answer("ask", {
        risk: "high",
        matchedRule: "built_in:publish",
        reason: "Pushes Git changes to another repository.",
      });
    }
    const allowSubject = shell?.grantPattern ?? (cmd && !shell?.composed ? cmd : undefined);
    const allowed =
      allowSubject && !action.dangerousSubflag
        ? repoPolicy.allowReadPatterns.find((p) => matchesCommandPattern(allowSubject, p, "exact"))
        : undefined;
    if (allowed) {
      return answer("allow", {
        risk: "low",
        toolKind: "read",
        matchedRule: `allowReadPatterns:${allowed}`,
        reason: "The project's rules allow this command.",
      });
    }
  } else if (action.asksInFullAuto) {
    return answer("ask", {
      risk: "high",
      matchedRule: "built_in:publish",
      reason: "Pushes Git changes to another repository.",
    });
  }

  const grant = (input.grants ?? []).find((g) =>
    grantMatches(g, {
      branch: input.branch,
      toolKind: cls.toolKind,
      command: shell?.grantPattern ?? cmd,
      composed: Boolean((shell?.composed || shell?.hasRedirects) && !shell?.grantPattern),
      dangerousSubflag: action.dangerousSubflag,
      targets,
    }),
  );
  if (grant) {
    return answer("allow", {
      matchedGrantId: grant.id,
      matchedRule: `grant:${grant.id}`,
      reason: "You allowed this on this branch.",
    });
  }
  if (action.unknownTool) return answer("ask", { matchedRule: "built_in:unknown_tool" });

  // Inside an active OS wall in Scoped/Full, project commands run freely; without a wall, non-read commands always ask.
  if (isWalledShell) {
    return answer("allow", {
      matchedRule: "mode:allow",
      reason: mode === "full_auto" ? "Runs inside the sandbox wall with internet open." : "Runs inside the OS sandbox wall.",
    });
  }
  const free =
    cls.toolKind === "read" ||
    cls.toolKind === "search" ||
    (!cmd && (mode === "scoped_auto" || mode === "full_auto") && ["edit", "delegate", "handoff"].includes(cls.toolKind)) ||
    (!cmd && mode === "full_auto");
  if (free && !action.controlFile) return answer("allow", { matchedRule: "mode:allow" });

  const reason = cmd && mode !== "ask" && !walled ? "Runs a command with no OS sandbox active." : cls.reason;
  return answer("ask", {
    matchedRule: "mode:ask",
    reason,
    ...(shell?.grantPattern ? { grantPattern: shell.grantPattern } : {}),
  });
}

export interface MayRule {
  label: string;
  rule: string;
  free: boolean;
}

export function describeMayRules(mode: PermissionMode, privacyTier: PrivacyTier, wallAvailable = true): MayRule[] {
  const provider: MayRule =
    privacyTier === "strict_local"
      ? { label: "Cloud providers", rule: "Blocked", free: false }
      : privacyTier === "venice_plus_local"
        ? { label: "Claude, Codex and Antigravity", rule: "Blocked", free: false }
        : { label: "Hand work to another provider", rule: "Allowed", free: true };
  const auto = mode === "scoped_auto" || mode === "full_auto";
  const scopedWebsitesRule =
    process.platform === "linux"
      ? "Blocked in bwrap (offline until Full)"
      : "Asks per website";
  return [
    { label: "Read files in this folder", rule: "Runs without asking", free: true },
    { label: "Edit files in this folder", rule: auto ? "Runs without asking" : "Asks first", free: auto },
    {
      label: "Commands inside the sandbox wall",
      rule: !wallAvailable ? "Asks first (no OS sandbox)" : auto ? "Runs inside the wall" : "Asks first",
      free: wallAvailable && auto,
    },
    {
      label: "Websites and internet",
      rule: privacyTier === "strict_local" ? "Blocked (Local only)" : mode === "full_auto" ? "Open" : scopedWebsitesRule,
      free: privacyTier !== "strict_local" && mode === "full_auto",
    },
    { label: "Leaving the project folder", rule: "Blocked by wall; asks first", free: false },
    { label: "Saved sign-ins & protected Git/config files", rule: "Blocked by wall", free: false },
    { label: "Delete, discard, force-push, publish", rule: "Always asks", free: false },
    provider,
  ];
}
