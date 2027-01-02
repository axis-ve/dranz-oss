import os from "node:os";
import path from "node:path";
import { USUAL_REASONS, type RiskLevel, type ToolKind } from "@dranz-oss/protocol";
import { brief } from "./brief.js";
import { checkCommand, type CommandCheck } from "./command-check.js";
import { defaultShell, type CommandShell } from "./command-shell.js";
import { findSensitive, findSensitivePath, isInside, onOtherComputer, physicalPath, projectFolder, relativePath } from "./path-scope.js";
import { REPO_POLICY_FILENAME } from "./policy-file.js";
import { readRegularFileInside } from "./safe-fs.js";

export interface ClassifyActionInput {
  toolName: string;
  command?: string;
  targetPath?: string;
  targetPaths?: string[];
  projectPath: string;
  cwd?: string;
  shell?: CommandShell;
  allowedAgentDirs?: readonly string[];
}

export interface ActionClassification {
  toolKind: ToolKind;
  risk: RiskLevel;
  outsideCheckout: boolean;
  sensitivePath: boolean;
  destructive: boolean;
  publishes: boolean;
  leaks: boolean;
  changesRules: boolean;
  reason: string;
}

const TOOL_KIND_GROUPS: Array<[ToolKind, string]> = [
  [
    "shell",
    "powershell run_shell run_shell_command run_command bash shell local_shell exec exec_command container.exec unified_exec write_stdin command_execution execute killshell killbash terminal",
  ],
  [
    "read",
    "read read_file read_many_files view view_file view_image notebookread ls list_files list_directory list_dir bashoutput taskoutput todoread todowrite update_plan think remember_preference forget_memory recall_memory search_conversation dranz_search_conversation record_decision quarantine_turn dranz_remember_preference dranz_forget_memory dranz_recall_memory dranz_record_decision dranz_quarantine_turn",
  ],
  ["search", "glob grep search search_files search_file_content grep_search find_files file_search codebase_search"],
  [
    "edit",
    "write edit multiedit notebookedit write_file edit_file create_file replace replace_in_file apply_patch file_change patch move str_replace_editor str_replace_based_edit_tool",
  ],
  ["network", "webfetch websearch web_fetch web_search google_web_search fetch http http_request generate_image mcp_tool_call"],
  ["delegate", "delegate delegate_task dranz_delegate task agent spawn_agent"],
  ["handoff", "handoff handoff_thread dranz_handoff"],
];

const TOOL_KINDS: Record<string, ToolKind> = Object.fromEntries(
  TOOL_KIND_GROUPS.flatMap(([kind, names]) => names.split(" ").map((name) => [name, kind])),
);

const NO_COMMAND = new Set(["write_stdin", "killshell", "killbash"]);
const DESTRUCTIVE_VERBS = new Set("delete remove destroy drop purge wipe erase truncate uninstall rm".split(" "));
const NETWORK_CMD =
  /\b(curl|wget|fetch|nc|netcat|ssh|scp|rsync|iwr|irm|invoke-webrequest|invoke-restmethod|bitsadmin|certutil)\b|\b(npm|pnpm|yarn)\s+(install|add|publish)\b/i;
const DANGEROUS_SUBFLAG =
  /\bgit\s+(?:-\S+\s+)*-c\s+|\bgit\s+.*\s--(?:ext-diff|upload-pack|receive-pack)|\bfind\b.*\s-(?:exec|execdir|ok|okdir|delete)\b|\bxargs\b|--checkpoint-action/i;
const CONTROL_FILE =
  /(?:^|[\\/])(\.git\.?|\.githooks|\.gitmodules|\.gitattributes|\.dranz|\.dranzpolicy\.json|\.cloaky|\.claude|\.mcp\.json|\.codex|\.agents?|\.husky|\.vscode|\.idea)(?:[\\/]|$)|^[\\/]?(_agents?)(?:[\\/]|$)/i;

/** Pure-FS (zero subprocess) read of repo-local `.git/config` `core.hooksPath` prefixes inside `root`. */
function localHooksPrefixes(root: string): string[] {
  try {
    const raw = readRegularFileInside(root, path.join(root, ".git", "config"), 64 * 1024).toString("utf8");
    const out: string[] = [];
    for (const match of raw.matchAll(/^\s*hooksPath\s*=\s*(.+?)\s*$/gim)) {
      const value = match[1]!.replace(/^["']|["']$/g, "").trim();
      const expanded = value === "~" || value.startsWith("~/") ? path.join(os.homedir(), value.slice(1)) : value;
      const abs = path.isAbsolute(expanded) ? physicalPath(expanded) : physicalPath(expanded, root);
      if (abs !== root && isInside(abs, root)) {
        const rel = relativePath(root, abs).replace(/^\/+|\/+$/g, "").toLowerCase();
        if (rel) out.push(rel);
      }
    }
    return out;
  } catch {
    return [];
  }
}

const kindOf = (name: string): ToolKind | undefined => (Object.hasOwn(TOOL_KINDS, name) ? TOOL_KINDS[name] : undefined);
const trimBlanks = (text = "") => text.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
const needsPath = (name: string) =>
  kindOf(name) === "edit" || /^(?:read|read_file|view|view_file|view_image|notebookread)$/.test(name);
const toolWords = (name: string) => name.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z\d]+/);

export const runsCommand = (toolName: string): boolean => {
  const normalized = toolName.trim().toLowerCase();
  return kindOf(normalized) === "shell" && !NO_COMMAND.has(normalized);
};

export const commandOf = (input: { toolName: string; command?: string }): string =>
  runsCommand(input.toolName) ? trimBlanks(input.command) : "";

export const runsMore = (text: string): boolean => DANGEROUS_SUBFLAG.test(text);

export interface Classified {
  classification: ActionClassification;
  shell?: CommandCheck;
  dangerousSubflag: boolean;
  unknownTool: boolean;
  controlFile: boolean;
  complexSyntax?: string;
  asksInFullAuto: boolean;
  targets: string[];
  paths: string[];
}

export function inspectAction(input: ClassifyActionInput): Classified {
  const name = input.toolName.trim().toLowerCase();
  const cmd = commandOf(input);
  const mcp = name.startsWith("mcp__");
  const targets = [input.targetPath, ...(input.targetPaths ?? [])].filter((p): p is string => Boolean(p));
  const namedKind: ToolKind | undefined = mcp ? "network" : kindOf(name);
  const text = cmd || trimBlanks(input.command);
  const extraRoots = input.allowedAgentDirs ?? [];
  const root = projectFolder(input.projectPath);
  const allowedRoots = [root, ...extraRoots.map((d) => physicalPath(d))];
  const found = text ? checkCommand(text, input.projectPath, input.cwd, input.shell ?? defaultShell(), extraRoots) : undefined;
  const shell = cmd ? found : undefined;

  const targetResolved = targets.map((target) => {
    const expanded = target === "~" || target.startsWith("~/") ? path.join(os.homedir(), target.slice(1)) : target;
    return physicalPath(expanded.replace(/\\/g, "/"), path.resolve(root, input.cwd ?? root));
  });

  let outside =
    found?.outside ??
    targets
      .map((target, idx) =>
        (/^\\\\|^\/\//.test(target) && (path.sep === "/" || onOtherComputer(target))) || !allowedRoots.some((r) => isInside(targetResolved[idx]!, r))
          ? `Reaches outside this folder: ${brief(target)}.`
          : undefined,
      )
      .find(Boolean);
  if (!cmd && targets.length === 0 && needsPath(name)) outside ??= "Does not say which file it touches.";
  if (!cmd && runsCommand(name)) outside ??= "Does not say which command it runs.";

  const fromRoot = (p: string) => {
    const base = [root, path.resolve(input.projectPath)].find((d) => path.isAbsolute(p) && isInside(p, d));
    return base === undefined ? p : `/${relativePath(base, p)}`;
  };
  const sensitive =
    findSensitive(text) ??
    targets.map((t) => findSensitivePath(fromRoot(t))).find(Boolean) ??
    found?.sensitive ??
    targetResolved.map((p) => findSensitivePath(fromRoot(p))).find(Boolean);

  const touched = [
    ...(found && !found.readOnly ? found.changed : []),
    ...(namedKind === "read" || namedKind === "search" ? [] : [...targets, ...targetResolved]),
  ];
  const hookDirs = localHooksPrefixes(root);
  const controlHit = touched.flatMap((p) => {
    const resolved = physicalPath(p, root);
    const own = extraRoots.find((d) => isInside(resolved, physicalPath(d)));
    const names = own ? [relativePath(physicalPath(own), resolved)] : [fromRoot(p), fromRoot(resolved)];
    return names
      .map((n) => {
        const match = CONTROL_FILE.exec(n);
        if (match) return match[1] ?? match[2];
        const clean = n.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
        return hookDirs.find((h) => clean === h || clean.startsWith(`${h}/`));
      })
      .filter((x): x is string => Boolean(x));
  })[0];

  const changesRules = touched.some(
    (p) => p.replace(/::[^/\\]*$/, "").toLowerCase().split(/[\\/]/).at(-1) === REPO_POLICY_FILENAME,
  );
  const dangerousSubflag = Boolean(cmd) && !shell?.readOnly && runsMore(cmd);
  const hasNet = Boolean(cmd) && !shell?.readOnly && NETWORK_CMD.test(cmd);
  const toolKind: ToolKind = cmd ? "shell" : (namedKind ?? "shell");
  const usedKind: ToolKind = hasNet ? "network" : toolKind;

  const done = (part: { toolKind: ToolKind; risk: RiskLevel; reason: string; destructive?: boolean }): Classified => ({
    classification: {
      outsideCheckout: Boolean(outside),
      sensitivePath: Boolean(sensitive),
      destructive: Boolean(part.destructive),
      publishes: Boolean(found?.publishes),
      leaks: Boolean(found?.leaks),
      changesRules,
      ...part,
    },
    shell,
    dangerousSubflag,
    unknownTool: !cmd && namedKind === undefined,
    controlFile: controlHit !== undefined,
    complexSyntax: found?.complex,
    asksInFullAuto: Boolean(found?.pushesGit),
    targets,
    paths: [...targetResolved, ...(found?.paths ?? [])],
  });

  if ((!cmd && toolWords(input.toolName).some((w) => DESTRUCTIVE_VERBS.has(w))) || found?.destructive) {
    return done({ toolKind, risk: "critical", destructive: true, reason: "Can delete or overwrite work for good." });
  }
  if (found?.publishes) {
    return done({
      toolKind: "network",
      risk: "critical",
      reason: "Publishes something other people get. It cannot be taken back.",
    });
  }
  if (sensitive) {
    return done({
      toolKind: usedKind,
      risk: hasNet ? "critical" : "high",
      destructive: hasNet,
      reason: `Touches a file that may hold passwords or keys: ${brief(sensitive)}.`,
    });
  }
  if (outside ?? found?.leaks) {
    return done({ toolKind: usedKind, risk: "high", reason: (outside ?? found?.leaks)! });
  }
  if (changesRules) {
    return done({
      toolKind,
      risk: "high",
      reason: "Changes the project's rules, which decide what may run without asking.",
    });
  }
  if (controlHit) {
    return done({
      toolKind,
      risk: "high",
      reason: /^\.git/i.test(controlHit)
        ? "Changes Git's own files, which decide what may run later."
        : `Changes ${controlHit}, which decides what other tools may run later.`,
    });
  }
  if (shell) {
    if (shell.readOnly) return done({ toolKind: "read", risk: "low", reason: "Only reads inside this folder." });
    if (shell.gitWrite) return done({ toolKind: "git_write", risk: "high", reason: "Changes Git history or branches." });
    return done({ toolKind: usedKind, risk: "medium", reason: hasNet ? "Uses the network." : USUAL_REASONS.command });
  }
  if (!namedKind) return done({ toolKind: "shell", risk: "medium", reason: "This app does not know this tool." });
  if (mcp) return done({ toolKind: "network", risk: "medium", reason: "Uses an outside tool." });

  const reasons: Record<ToolKind, { risk: RiskLevel; reason: string }> = {
    read: { risk: "low", reason: "Only reads inside this folder." },
    search: { risk: "low", reason: "Only reads inside this folder." },
    edit: { risk: "medium", reason: USUAL_REASONS.edit },
    shell: { risk: "medium", reason: USUAL_REASONS.command },
    network: { risk: "medium", reason: "Uses the network." },
    git_write: { risk: "high", reason: "Changes Git history or branches." },
    delegate: { risk: "low", reason: "Gives a task to another agent." },
    handoff: { risk: "low", reason: "Moves the thread to another agent." },
  };
  return done({ toolKind: namedKind, ...reasons[namedKind] });
}

export const classifyToolAction = (input: ClassifyActionInput): ActionClassification => inspectAction(input).classification;
