import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DranzPolicyFileSchema, type DranzPolicyFile, type PolicyApprovalCheck } from "@dranz-oss/protocol";
import { escapeRegExp, globToRegExp, isInside, physicalPath, projectFolder } from "./path-scope.js";

export const REPO_POLICY_FILENAME = ".dranzpolicy.json";

const tidy = (pattern: string): string => pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
const slashed = (file: string): string => file.split(path.sep).join("/");

/** Whether a policy pattern fits a command or tool name. "contains" matches on word/operator borders. */
export function matchesCommandPattern(subject: string, pattern: string, mode: "exact" | "contains"): boolean {
  const s = subject.trim();
  const p = pattern.trim();
  if (!s || !p) return false;
  if (/[*?]/.test(p)) {
    const body = escapeRegExp(p).replace(/(?:\\\*)+/g, ".*").replaceAll("\\?", ".");
    const re = mode === "exact" ? new RegExp(`^${body}$`, "is") : new RegExp(`(?:^|[;&|(\\s])${body}(?:$|[;&|)\\s])`, "is");
    return re.test(s);
  }
  return mode === "exact" ? s === p : new RegExp(`(?:^|[;&|(\\s])${escapeRegExp(p)}(?:$|[;&|)\\s])`, "is").test(s);
}

/** Whether a policy pattern fits a path, given in any form or through a link. */
export function matchesPathPattern(candidate: string, pattern: string, projectPath: string): boolean {
  const name = tidy(pattern);
  if (!name) return false;
  const root = projectFolder(projectPath);
  const real = path.relative(root, physicalPath(candidate, root)).replace(/\\/g, "/");
  const given = candidate.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const targets = [real, given].filter(Boolean);
  if (!name.includes("/")) targets.push(path.posix.basename(real || given));

  const wild = /[*?]/.test(name);
  const lower = name.toLowerCase();
  if (!wild) {
    return targets.some((t) => {
      const lt = t.toLowerCase();
      return lt === lower || lt.startsWith(`${lower}/`);
    });
  }
  const variants = [name, ...(/[\\/]\s*$/.test(pattern) ? [`${name}/**`] : [])];
  return variants.map(globToRegExp).some((re) => targets.some((t) => re.test(t)));
}

function globReachesDenied(candidate: string, pattern: string, projectPath: string, root: string): boolean {
  const segs = candidate.replace(/\\/g, "/").replace(/^\.\//, "").split("/").filter(Boolean);
  const wildIdx = segs.findIndex((s) => /[*?\[]/.test(s));
  if (wildIdx < 0) return false;
  try {
    const dir = path.join(root, ...segs.slice(0, wildIdx));
    const re = globToRegExp(segs[wildIdx]!);
    return fs
      .readdirSync(dir)
      .some((entry) => re.test(entry) && matchesPathPattern(path.join(...segs.slice(0, wildIdx), entry, ...segs.slice(wildIdx + 1)), pattern, projectPath));
  } catch {
    return false;
  }
}

/** The first denied path that a call touches, searches, or removes together with its folder. */
export function findMatchingDenyPath(
  policy: DranzPolicyFile,
  input: {
    targets: string[];
    commands: string[][];
    rawCommand?: string;
    paths: string[];
    removes: string[];
    projectPath: string;
    recursiveSearch?: boolean;
  },
): string | undefined {
  const splitRev = (token: string): string[] => {
    const idx = token.lastIndexOf(":");
    return idx > 0 && !token.includes("://") && !/^[a-z]:/i.test(token) ? [token, token.slice(idx + 1)] : [token];
  };
  const rawTokens = (input.rawCommand ?? "")
    .split(/[\s'"`(){},;=&|<>@+]+/)
    .map((t) => t.replace(/^\$PWD[\\/]|^[^:]*:-/i, ""))
    .filter((t) => t && !t.startsWith("-"));
  const words = input.commands.flat().filter((t) => t && !t.startsWith("-"));
  const candidates = new Set([...input.targets, ...input.paths, ...words, ...rawTokens].flatMap(splitRev));
  const root = projectFolder(input.projectPath);

  return policy.denyPaths.find((pattern) => {
    if (
      input.recursiveSearch ||
      [...candidates].some((c) => matchesPathPattern(c, pattern, input.projectPath) || globReachesDenied(c, pattern, input.projectPath, root))
    ) {
      return true;
    }
    const clean = tidy(pattern);
    if (!clean.includes("/")) return false;
    const parts = clean.split("/");
    const wildIdx = parts.findIndex((p) => /[*?]/.test(p));
    const folder = physicalPath((wildIdx === -1 ? parts : parts.slice(0, wildIdx)).join("/"), root);
    const full = [slashed(folder), ...(wildIdx === -1 ? [] : parts.slice(wildIdx))].join("/");
    const matchers = [full, full.replace(/(\/\*\*)+$/, "")].map((p) => globToRegExp(tidy(p)));
    return (
      input.paths.map(slashed).some((p) => matchers.some((m) => m.test(p)) || p.startsWith(`${full}/`)) ||
      input.removes.some((p) => isInside(folder, p))
    );
  });
}

export const isDeniedPath = (policy: DranzPolicyFile | null, projectPath: string, file: string): boolean =>
  Boolean(
    policy &&
      policy.denyPaths.length > 0 &&
      findMatchingDenyPath(policy, {
        targets: [file],
        commands: [],
        paths: [physicalPath(path.resolve(projectPath, file))],
        removes: [],
        projectPath,
      }),
  );

export interface PolicyWishes {
  hash: string;
  allows: string[];
}

export function readPolicyFile(projectPath: string): { policy: DranzPolicyFile; wishes: PolicyWishes } | null {
  if (!projectPath?.trim()) return null;
  const policyPath = path.join(path.resolve(projectPath), REPO_POLICY_FILENAME);
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  const nonBlock = typeof fs.constants.O_NONBLOCK === "number" ? fs.constants.O_NONBLOCK : 0;
  let bytes: Buffer;
  let fd: number | undefined;
  try {
    if (!noFollow) {
      const st = fs.lstatSync(policyPath);
      if (st.isSymbolicLink()) throw new Error(`Refusing to read ${REPO_POLICY_FILENAME}: symbolic links are not allowed.`);
      if (!st.isFile()) throw new Error(`Refusing to read ${REPO_POLICY_FILENAME}: must be a regular file.`);
    }
    fd = fs.openSync(policyPath, fs.constants.O_RDONLY | noFollow | nonBlock);
    if (!fs.fstatSync(fd).isFile()) {
      throw new Error(`Refusing to read ${REPO_POLICY_FILENAME}: must be a regular file.`);
    }
    bytes = fs.readFileSync(fd);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    if (code === "ELOOP") {
      throw new Error(`Refusing to read ${REPO_POLICY_FILENAME}: symbolic links are not allowed.`);
    }
    if (err instanceof Error && err.message.startsWith(`Refusing to read ${REPO_POLICY_FILENAME}`)) throw err;
    throw new Error(`Failed to read ${REPO_POLICY_FILENAME}.`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error(`Malformed JSON in ${REPO_POLICY_FILENAME}.`);
  }
  const validated = DranzPolicyFileSchema.safeParse(parsed);
  if (!validated.success) {
    const issues = validated.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new Error(`Invalid ${REPO_POLICY_FILENAME}: ${issues}`);
  }
  return {
    policy: validated.data,
    wishes: {
      hash: createHash("sha256").update(bytes).digest("hex"),
      allows: validated.data.allowReadPatterns,
    },
  };
}

export function loadRepoPolicy(projectPath: string, approvals?: PolicyApprovalCheck): DranzPolicyFile | null {
  const read = readPolicyFile(projectPath);
  if (!read) return null;
  if (read.wishes.allows.length === 0 || approvals?.has(projectPath, read.wishes.hash)) return read.policy;
  return { ...read.policy, allowReadPatterns: [] };
}
