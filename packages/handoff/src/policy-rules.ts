import type { DranzPolicyFile, GrantRecord, PermissionMode, PolicyEvaluation } from "@dranz-oss/protocol";
import { effectiveMode, evaluatePermission, type EvaluatePermissionInput } from "./permissions.js";

export interface PolicyRule {
  id: string;
  effect: "allow" | "ask" | "deny";
  rule: string;
  isPattern: boolean;
  scope: string;
  source: "built_in" | "policy_file" | "grant" | "mode";
}

type PatternList = "denyPaths" | "denyPatterns" | "requireApprovalPatterns" | "allowReadPatterns";

const LISTS: Array<{ list: PatternList; effect: PolicyRule["effect"]; scope: string }> = [
  { list: "denyPaths", effect: "deny", scope: "Paths" },
  { list: "denyPatterns", effect: "deny", scope: "Commands" },
  { list: "requireApprovalPatterns", effect: "ask", scope: "Commands and paths" },
  { list: "allowReadPatterns", effect: "allow", scope: "Commands" },
];

const WIPE: PolicyRule = { id: "built_in:wipe", effect: "ask", rule: "Deletes the whole project, your home folder or a disk", isPattern: false, scope: "Everything", source: "built_in" };

const BUILT_IN: PolicyRule[] = [
  { id: "built_in:destructive", effect: "ask", rule: "Deletes or discards work", isPattern: false, scope: "Everything", source: "built_in" },
  { id: "built_in:publish", effect: "ask", rule: "Publishes a package", isPattern: false, scope: "Everything", source: "built_in" },
  { id: "built_in:outside", effect: "ask", rule: "Outside the project folder", isPattern: false, scope: "Everything", source: "built_in" },
  { id: "built_in:credentials", effect: "ask", rule: "Names a credential file", isPattern: false, scope: "Everything", source: "built_in" },
  { id: "built_in:secrets", effect: "ask", rule: "Shows keys, or sends files away", isPattern: false, scope: "Commands", source: "built_in" },
  { id: "built_in:rules", effect: "ask", rule: "Changes the project's rules file", isPattern: false, scope: "Everything", source: "built_in" },
];

const UNKNOWN_TOOL: PolicyRule = {
  id: "built_in:unknown_tool",
  effect: "ask",
  rule: "A tool the gate does not know",
  isPattern: false,
  scope: "Tools",
  source: "built_in",
};

const MODE_ALLOWS: Record<PermissionMode, string> = {
  ask: "Reading in the folder",
  scoped_auto: "Reading and editing in the folder, looking things up on the web, and commands in a sandbox",
  full_auto: "Everything, without asking",
};

export interface PolicyRulesInput {
  mode: PermissionMode;
  grants: GrantRecord[];
  repoPolicy?: DranzPolicyFile | null;
}

export function listPolicyRules({ mode, grants, repoPolicy }: PolicyRulesInput): PolicyRule[] {
  const counted = effectiveMode(mode, repoPolicy);
  const full = counted === "full_auto";
  const fromFile = (deny: boolean) =>
    LISTS.filter(({ effect }) => (effect === "deny") === deny).flatMap(({ list, effect, scope }) =>
      (repoPolicy?.[list] ?? []).map(
        (rule): PolicyRule => ({ id: `${list}:${rule}`, effect, rule, isPattern: true, scope, source: "policy_file" }),
      ),
    );

  const grantRules = grants.map((g): PolicyRule => {
    const any = !g.scopePattern.trim() || g.scopePattern.trim() === "*";
    return {
      id: `grant:${g.id}`,
      effect: "allow",
      rule: any ? `Any ${g.toolKind.replace("_", " ")}` : g.scopePattern,
      isPattern: !any,
      scope: `Branch ${g.branch}`,
      source: "grant",
    };
  });

  return [
    ...fromFile(true),
    WIPE,
    ...(full ? [] : BUILT_IN),
    ...fromFile(false),
    ...grantRules,
    ...(full ? [] : [UNKNOWN_TOOL]),
    { id: "mode:allow", effect: "allow", rule: MODE_ALLOWS[counted], isPattern: false, scope: "Everything", source: "mode" },
    ...(full
      ? []
      : [{ id: "mode:ask", effect: "ask", rule: "Everything else", isPattern: false, scope: "Everything", source: "mode" } as const]),
  ];
}

export const testPolicy = (
  input: EvaluatePermissionInput & { repoPolicy: DranzPolicyFile | null },
): PolicyEvaluation & { ruleId?: string } => {
  const ev = evaluatePermission(input);
  return { ...ev, ruleId: ev.matchedRule };
};
