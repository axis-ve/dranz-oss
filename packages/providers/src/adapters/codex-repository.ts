import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeniedPath, loadRepoPolicy } from "@dranz-oss/handoff/permissions";
import { foldersUpFrom, readRepositoryFile, repositoryRoot } from "../repository-files.js";

/** What Codex reads of these files unless told otherwise. */
export const MAX_INSTRUCTIONS_BYTES = 32 * 1024;

/**
 * Overrides for one thread that make Codex leave out the repository's `.codex` folder: its command rules, which run
 * commands without asking, and its hooks, MCP servers and settings. Without a trust level, Codex also writes into the
 * person's own config that it trusts the folder. The folder that counts can be any one above, so all are named.
 */
export function untrustedFolders(projectPath: string): Record<string, unknown> {
  let real = projectPath;
  try {
    real = fs.realpathSync.native(projectPath);
  } catch {
    // Codex reports a folder that is not there.
  }
  const folders = [...foldersUpFrom(projectPath), ...foldersUpFrom(real)];
  return { projects: Object.fromEntries(folders.map((dir) => [dir, { trust_level: "untrusted" }])) };
}

/**
 * The repository's AGENTS.md files from its root down to the project. Codex skips them in a folder it does not trust, and
 * a model that is only reached by an address does not know of them. Of `names`, the first one a folder has counts.
 */
export function repositoryInstructions(projectPath: string, { names = ["AGENTS.override.md", "AGENTS.md"], maxBytes = MAX_INSTRUCTIONS_BYTES }: { names?: readonly string[]; maxBytes?: number } = {}): string | undefined {
  const root = repositoryRoot(projectPath);
  const folders = foldersUpFrom(projectPath);
  const policies = [...new Set([root, projectPath])].map((dir) => ({ dir, policy: loadRepoPolicy(dir) }));
  // The file can be a link to one that the repository keeps from agents.
  const read = (file: string) => (policies.some(({ dir, policy }) => isDeniedPath(policy, dir, file)) ? undefined : readRepositoryFile(root, file));
  const texts = folders.slice(0, folders.indexOf(root) + 1).reverse().flatMap((dir) => {
    const [name, text] = names.map((one) => [one, read(path.join(dir, one))] as const).find(([, found]) => found?.trim()) ?? [];
    return text ? [`# ${name === "CLAUDE.md" ? name : "AGENTS.md"} instructions for ${dir}\n\n${text.trim()}`] : [];
  });
  if (texts.length === 0) return undefined;
  return Buffer.from(texts.join("\n\n")).subarray(0, maxBytes).toString("utf8");
}

/** Whether the person has saved command rules in Codex. Codex runs what they allow without asking anyone. */
export function hasSavedCommandRules(): boolean {
  const dir = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "rules");
  try {
    return fs.readdirSync(dir).some((name) => name.endsWith(".rules") && /^\s*prefix_rule\s*\(/m.test(fs.readFileSync(path.join(dir, name), "utf8")));
  } catch {
    return false;
  }
}
