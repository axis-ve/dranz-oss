import os from "node:os";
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
import type { CommandCheck } from "./command-check.js";
import { commandOf, inspectAction, runsMore, type ClassifyActionInput } from "./classify.js";
import { agentOwnDirsForProject, isInside, physicalPath, projectFolder } from "./path-scope.js";
import { canReadCommands } from "./shell-parser.js";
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

const WIPES_DISK =
  /\b(?:mkfs(?:\.\w+)?|newfs_\w+|wipefs|diskutil\s+(?:erase|partition|apfs\s+delete)\w*|dd\b[^|;&]*\bof=\/dev\/(?!null)|(?:cp|tee|shred)\b[^|;&]*\s\/dev\/r?(?:disk|sd|hd|vd|nvme)|format(?:\.com)?\s+[a-z]:)|>\s*\/dev\/r?(?:disk|sd|hd|vd|nvme)/i;

const DELETES = /(?:^|[^\w-])(?:rm|rmdir|unlink|shred|find|xargs|del|erase|rd|ri|remove-item)(?![\w-])/i;

/** What no mode does without a question: nobody means to lose the whole project, its history, their home folder or a disk. */
function wipesEverything(shell: CommandCheck | undefined, removes: string[], command: string, projectPath: string): boolean {
  const project = projectFolder(projectPath);
  const home = physicalPath(os.homedir());
  const keeps = (place: string): boolean => {
    const gone = path.resolve(project, place.replace(/[\\/]+\*+$/, "/"));
    return /^[a-z]:[\\/]*\**$/i.test(place) || gone === path.join(project, ".git") || [home, project].some((kept) => isInside(kept, gone));
  };
  if (WIPES_DISK.test(command) || removes.some(keeps)) return true;
  // `D=~; rm -rf $D` and `rm -rf "$PWD"`: the words say it once the names are filled in.
  const commands = shell?.commands ?? [];
  const known = new Map([["HOME", home], ["PWD", project]]);
  for (const [word, ...more] of commands) {
    const set = more.length === 0 ? /^([A-Za-z_]\w*)=([^$`]*)$/.exec(word ?? "") ?? /^([A-Za-z_]\w*)=\$\{?(?:HOME|PWD)\}?$/.exec(word ?? "") : null;
    if (set) known.set(set[1]!, set[2] ?? (word!.includes("PWD") ? project : home));
  }
  const fill = (word: string) => word.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, name: string) => known.get(name) ?? all).replace(/^~(?=\/|$)/, home);
  return commands.some(([bin, ...args]) => {
    const rest = args.map(fill);
    if (bin === "rm") return rest.some((a) => !a.startsWith("-") && !a.includes("$") && keeps(a));
    if (bin === "xargs") return rest.some((a) => /(?:^|\/)rm$/.test(a)) && commands.some((words) => words.join(" ") === "git ls-files");
    if (bin !== "find") return false;
    const from = rest.findIndex((a) => a.startsWith("-"));
    const tests = rest.slice(from);
    const all = tests.every((a, k) => !a.startsWith("-") || /^-(?:delete|exec|execdir|depth|f|r|rf|fr|print|xdev)$/.test(a) || (a === "-type" && tests[k + 1] === "f"));
    return all && (tests.includes("-delete") || tests.some((a, k) => /^-exec(?:dir)?$/.test(a) && /(?:^|\/)rm$/.test(tests[k + 1] ?? ""))) && (from > 0 ? rest.slice(0, from) : ["."]).some(keeps);
  });
}

/** Decides whether an action may run: privacy -> repo deny -> built-in safety asks -> repo approval/allow -> grants -> wall/mode defaults. */
export function evaluatePermission(input: EvaluatePermissionInput): PolicyEvaluation {
  const repoPolicy =
    input.repoPolicy === undefined ? loadRepoPolicy(input.projectPath, input.policyApprovals) : input.repoPolicy;
  const mode = effectiveMode(input.mode, repoPolicy);
  const full = mode === "full_auto";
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
  // `C=push; git $C` and `D=private; cat $D/a` hold the words of a rule, and only running them shows the rest.
  const words = new Set(cmd.split(/[\s'"`(){};&|<>=$/]+/));
  const names = (pattern: string) => pattern.split(/[\s*?/]+/).filter(Boolean).every((word) => words.has(word));
  const blind = full && !walled && Boolean(action.complexSyntax);
  const matches = (pattern: string) => subjects.some((s) => matchesCommandPattern(s, pattern, "contains")) || Boolean(shell?.hidden && names(pattern));

  if (repoPolicy) {
    const deniedPath = (blind && repoPolicy.denyPaths.find(names)) || findMatchingDenyPath(repoPolicy, {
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
  // Until the command reader has started, or when it never does, nobody can say what this would take with it.
  if (full && cmd && !canReadCommands() && DELETES.test(cmd)) {
    return answer("ask", { risk: "critical", destructive: true, matchedRule: "built_in:wipe", reason: "Deletes something, and this command could not be checked." });
  }
  if (mode !== "ask" && wipesEverything(shell, shell?.removes ?? (cls.destructive ? action.paths : []), cmd, input.projectPath)) {
    return answer("ask", { risk: "critical", destructive: true, matchedRule: "built_in:wipe", reason: "Would delete the whole project, your home folder or a disk." });
  }
  if (cls.destructive && !full && !(isWalledShell && shell && !shell.losesWork)) {
    return answer("ask", {
      risk: "critical",
      outsideCheckout: cls.outsideCheckout,
      destructive: true,
      matchedRule: "built_in:destructive",
    });
  }
  if (cls.publishes && !full) {
    return answer("ask", {
      outsideCheckout: cls.outsideCheckout,
      destructive: false,
      matchedRule: "built_in:publish",
    });
  }
  // In the sandbox it can't write there, and can't read what is private. What it needs beyond that, the agent has to ask for.
  if (cls.outsideCheckout && !full && !isWalledShell) {
    return answer("ask", {
      risk: "high",
      outsideCheckout: true,
      destructive: false,
      matchedRule: "built_in:outside",
    });
  }
  if (cls.sensitivePath && !full) {
    return answer("ask", {
      risk: "high",
      outsideCheckout: false,
      destructive: false,
      matchedRule: "built_in:credentials",
    });
  }
  if (cls.leaks && !full) {
    return answer("ask", {
      outsideCheckout: false,
      destructive: false,
      matchedRule: "built_in:secrets",
    });
  }
  if ((cls.changesRules || action.controlFile) && !full) {
    return answer("ask", {
      risk: "high",
      outsideCheckout: false,
      destructive: false,
      matchedRule: "built_in:rules",
    });
  }
  if (!isWalledShell && !full && action.complexSyntax) {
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
        (blind && names(pattern)) ||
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
    if (action.asksInFullAuto && !full) {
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
  } else if (action.asksInFullAuto && !full) {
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
  const online = cls.toolKind === "network" || action.asksInFullAuto;
  if (full && !(online && input.privacyTier === "strict_local")) return answer("allow", { matchedRule: "mode:allow", reason: "Full access runs everything without a question." });
  if (action.unknownTool) return answer("ask", { matchedRule: "built_in:unknown_tool" });

  // In a sandbox commands run freely in Auto. Without one, what does more than read asks.
  if (isWalledShell) {
    return answer("allow", {
      matchedRule: "mode:allow",
      reason: "Runs inside the OS sandbox wall.",
    });
  }
  const free =
    cls.toolKind === "read" ||
    cls.toolKind === "search" ||
    (!cmd && mode === "scoped_auto" && ["edit", "delegate", "handoff"].includes(cls.toolKind)) ||
    // Looking something up on the web, and not a tool server, which can do anything.
    (!cmd && mode === "scoped_auto" && input.privacyTier !== "strict_local" && /^(?:web_?(?:fetch|search)|google_web_search|fetch)$/i.test(input.toolName.trim()));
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
  const auto = mode === "scoped_auto";
  const scopedWebsitesRule =
    process.platform === "linux"
      ? "Blocked in bwrap (offline until Full access)"
      : "Asks per website";
  if (mode === "full_auto") {
    return [
      { label: "Reading, editing and commands, also outside this folder", rule: "Runs without asking", free: true },
      { label: "Websites and internet", rule: privacyTier === "strict_local" ? "Blocked (Local only)" : "Open", free: privacyTier !== "strict_local" },
      { label: "Delete, discard, force-push, publish", rule: "Runs without asking", free: true },
      { label: "Deleting the whole project, your home folder or a disk", rule: "Always asks", free: false },
      { label: "What the project's rules block", rule: "Blocked", free: false },
      provider,
    ];
  }
  return [
    { label: "Read files in this folder", rule: "Runs without asking", free: true },
    { label: "Edit files in this folder", rule: auto ? "Runs without asking" : "Asks first", free: auto },
    {
      label: "Commands inside the sandbox wall",
      rule: !wallAvailable ? "Asks first (no OS sandbox)" : auto ? "Runs inside the wall" : "Asks first",
      free: wallAvailable && auto,
    },
    {
      label: "Websites that a command reaches",
      rule: privacyTier === "strict_local" ? "Blocked (Local only)" : scopedWebsitesRule,
      free: false,
    },
    { label: "Web search and opening a page", rule: auto && privacyTier !== "strict_local" ? "Runs without asking" : "Asks first", free: auto && privacyTier !== "strict_local" },
    { label: "Leaving the project folder", rule: auto ? "Blocked by wall; asks when it has to" : "Blocked by wall; asks first", free: false },
    { label: "Saved sign-ins & protected Git/config files", rule: "Blocked by wall", free: false },
    { label: "Delete, discard, force-push, publish", rule: "Always asks", free: false },
    provider,
  ];
}
