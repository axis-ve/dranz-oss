import path from "node:path";
import { readRepositoryFile, repositoryRoot } from "../repository-files.js";

/** The rules in a repository's Claude settings that only make things stricter. */
export interface ClaudeRepositoryRules {
  deny: string[];
  ask: string[];
}

/** Reads the deny and ask rules of a repository's Claude settings, so they hold while the rest of those files is left out. */
export function claudeRepositoryRules(projectPath: string): ClaudeRepositoryRules {
  const root = repositoryRoot(projectPath);
  const files = [...new Set([path.join(projectPath, ".claude/settings.json"), path.join(projectPath, ".claude/settings.local.json"), path.join(root, ".claude/settings.local.json")])];
  const rules: ClaudeRepositoryRules = { deny: [], ask: [] };
  for (const file of files) {
    let permissions: Record<string, unknown> | undefined;
    try {
      permissions = (JSON.parse(readRepositoryFile(root, file) ?? "{}") as { permissions?: Record<string, unknown> } | null)?.permissions;
    } catch {
      // Claude Code skips a settings file it cannot read too.
    }
    for (const kind of ["deny", "ask"] as const) {
      const list = permissions?.[kind];
      if (Array.isArray(list)) rules[kind].push(...list.filter((rule): rule is string => typeof rule === "string"));
    }
  }
  return rules;
}
