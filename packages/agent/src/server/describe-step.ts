import { redactSecrets } from "@dranz-oss/handoff";
import { stepTarget } from "@dranz-oss/protocol";

/** A tool's name and what it worked on, in one line (redacted before SQLite/SSE persistence). */
export function describeStep(name: string, input: unknown, projectPath: string): { name: string; detail?: string } {
  const raw = stepTarget(input, projectPath);
  const detail = raw ? redactSecrets(raw).text : undefined;
  return { name, ...(detail ? { detail } : {}) };
}
