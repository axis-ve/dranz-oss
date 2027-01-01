import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { diffTrees, type CheckpointDiffSummary } from "./checkpoints.js";
import { runGit } from "./git.js";
import { loadRepoPolicy } from "./policy-file.js";

/** A folder larger than this is not copied to find out what changed in it. */
const MAX_FILES = 5_000;
const MAX_BYTES = 64 * 1024 * 1024;

const SKIPPED_FOLDERS = [".git", "node_modules", ".dranz", ".venv", "venv", "__pycache__", ".next", ".cache"];
/** Files that hold secrets are never copied, so their contents cannot turn up in a diff either. */
const SECRET_FILES = [
  ".env", ".env.*", ".envrc", "secrets.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.tfstate", "*.tfstate.*",
  "*.keychain", "*.keychain-db", "*.kdbx", "id_rsa*", "id_ed25519*", "id_ecdsa*", "id_dsa*",
  ".npmrc", ".netrc", "_netrc", ".pypirc", ".git-credentials", ".pgpass", ".my.cnf", ".mylogin.cnf",
  "credentials*", "auth.json",
];

export interface FolderChanges {
  /** What changed since the start. */
  changes(): Promise<CheckpointDiffSummary>;
  /** Deletes the copy. */
  close(): void;
}

function isSmallEnough(root: string): boolean {
  let files = 0;
  let bytes = 0;
  const folders = [root];
  while (folders.length > 0) {
    const folder = folders.pop()!;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.includes(entry.name)) folders.push(full);
      } else if (entry.isFile()) {
        bytes += fs.statSync(full).size;
        if (++files > MAX_FILES || bytes > MAX_BYTES) return false;
      }
    }
  }
  return true;
}

/**
 * Finds out what changes in a folder that is not a Git repository. Git compares the files, but keeps its copy in a
 * temporary folder: nothing is added to the project. Null when the folder is too large, or Git is missing.
 */
export async function watchFolder(projectPath: string): Promise<FolderChanges | null> {
  const root = path.resolve(projectPath);
  let store: string | undefined;
  const close = () => {
    if (store) fs.rmSync(store, { recursive: true, force: true });
  };
  try {
    if (!isSmallEnough(root)) return null;
    store = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-changes-"));
    const env = { GIT_DIR: store, GIT_WORK_TREE: root };
    if (!(await runGit(root, ["init", "--quiet"], undefined, env)).ok) return close(), null;
    fs.mkdirSync(path.join(store, "info"), { recursive: true });
    let policyExcludes: string[] = [];
    try { policyExcludes = loadRepoPolicy(root)?.denyPaths ?? []; } catch { /* ignore malformed policy */ }
    fs.writeFileSync(path.join(store, "info", "exclude"), [...SKIPPED_FOLDERS.map((name) => `${name}/`), ...SECRET_FILES, ...policyExcludes].join("\n"));
    const save = async () => {
      if (!(await runGit(root, ["add", "-A", "."], 30_000, env)).ok) return undefined;
      const tree = await runGit(root, ["write-tree"], 15_000, env);
      return tree.ok ? tree.stdout.trim() || undefined : undefined;
    };
    const before = await save();
    if (!before) return close(), null;
    return {
      changes: async () => {
        const after = await save();
        return after ? diffTrees(root, before, after, env) : { files: [], totalInsertions: 0, totalDeletions: 0, truncated: false };
      },
      close,
    };
  } catch {
    close();
    return null;
  }
}
