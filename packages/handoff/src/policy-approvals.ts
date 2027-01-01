import fs from "node:fs";
import path from "node:path";
import type { PolicyApprovalCheck } from "@dranz-oss/protocol";
import { isInside, physicalPath } from "./path-scope.js";
import { readPolicyFile, type PolicyWishes } from "./policy-file.js";

export interface PolicyApprovals extends PolicyApprovalCheck { pending(projectPath: string): PolicyWishes | null; approve(projectPath: string, hash: string): void; withdraw(projectPath: string): void; }
const FILE = "policy-approvals.json";
/** Keeps approvals in `dataFolder` outside any project so agents cannot modify them. */
export function openPolicyApprovals(dataFolder: string): PolicyApprovals {
  const file = path.join(path.resolve(dataFolder), FILE);
  const read = (): Record<string, string> => { try { const s: unknown = JSON.parse(fs.readFileSync(file, "utf8")); return s && typeof s === "object" ? Object.fromEntries(Object.entries(s).filter(([, h]) => typeof h === "string")) : {}; } catch { return {}; } };
  const write = (saved: Record<string, string>) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const draft = `${file}.${process.pid}.tmp`; fs.writeFileSync(draft, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 }); fs.renameSync(draft, file); };
  const reachable = (p: string) => isInside(physicalPath(file), physicalPath(p));
  const has = (projectPath: string, hash: string): boolean => { if (reachable(projectPath)) return false; const saved = read(), key = physicalPath(projectPath); return Object.hasOwn(saved, key) && saved[key] === hash; };
  return {
    has,
    pending(projectPath) { const w = readPolicyFile(projectPath)?.wishes; return w && w.allows.length > 0 && !has(projectPath, w.hash) ? w : null; },
    approve(projectPath, hash) { if (reachable(projectPath)) throw new Error("Approvals must be kept outside the project, where its agents cannot write."); if (readPolicyFile(projectPath)?.wishes.hash !== hash) throw new Error("The project's rules changed since you read them."); write({ ...read(), [physicalPath(projectPath)]: hash }); },
    withdraw(projectPath) { const saved = read(); delete saved[physicalPath(projectPath)]; write(saved); },
  };
}
