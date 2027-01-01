import { plainWords, type CommandShell } from "@dranz-oss/handoff/permissions";
import { pathInProject } from "../copy-paths.js";

export type CodexItem = Record<string, unknown> & { id?: string; type?: string };

/** Codex reports `/bin/zsh -lc '<script>'`; policy, grants and people all care about the script. */
export function readShellCall(call: string): { command: string; shell: CommandShell } {
  const whole = { command: call, shell: process.platform === "win32" ? "cmd" : "posix" } as const;
  const argv = plainWords(call);
  // Anything else stays as it is, and is judged as a whole.
  if (!argv || argv.length < 3) return whole;
  const script = argv.at(-1)!;
  const program = argv[0]!.split(/[\\/]/).at(-1)!.toLowerCase().replace(/\.exe$/, "");
  const flags = argv.slice(1, -1).join(" ").toLowerCase();
  if (/^(?:ba|z|da)?sh$/.test(program) && /^-l?c$/.test(flags)) return { command: script, shell: "posix" };
  if (/^(?:powershell|pwsh)$/.test(program) && /^(?:-(?:noprofile|nologo|noninteractive) )*-command$/.test(flags)) return { command: script, shell: "powershell" };
  return program === "cmd" && flags === "/c" ? { command: script, shell: "cmd" } : whole;
}

export function changedPaths(item: CodexItem | undefined): string[] {
  const changes = (item?.changes ?? []) as CodexChange[];
  return changes.flatMap((c) => [c.path, c.kind?.move_path]).filter((p): p is string => Boolean(p));
}

export function hasFileDeletion(item: CodexItem | undefined): boolean {
  return ((item?.changes ?? []) as CodexChange[]).some((c) => c.kind?.type === "delete");
}

/** Items that are something Codex does, as opposed to something it says. */
export function describeCodexItem(item: CodexItem): { name: string; input: unknown } | undefined {
  switch (item.type) {
    case "commandExecution":
      return { name: "run_shell", input: { command: readShellCall(String(item.command ?? "")).command, cwd: item.cwd } };
    case "fileChange": {
      const kinds = new Set(((item.changes ?? []) as CodexChange[]).map((change) => change.kind?.type));
      if (kinds.has("delete")) return { name: "delete_file", input: { changes: item.changes } };
      const only = kinds.size === 1 ? [...kinds][0] : undefined;
      return { name: only === "add" ? "write_file" : "edit_file", input: { changes: item.changes } };
    }
    case "mcpToolCall":
      return { name: `mcp__${item.server}__${item.tool}`, input: item.arguments };
    case "dynamicToolCall":
    case "collabAgentToolCall":
      return { name: String(item.tool), input: item.arguments ?? { prompt: item.prompt } };
    case "webSearch":
      return { name: "web_search", input: { query: item.query } };
    case "imageGeneration":
      return { name: "generate_image", input: item.revisedPrompt ? { prompt: item.revisedPrompt } : {} };
    default:
      return undefined;
  }
}

interface CodexChange {
  path?: string;
  kind?: { type?: string; move_path?: string | null };
  diff?: string;
}

/** What Codex wants to change, for a person to judge, so every path is given in full. */
export function proposedChanges(item: CodexItem): string {
  return ((item.changes ?? []) as CodexChange[]).map((c) => `${c.kind?.type ?? "change"} ${c.path}\n${c.diff ?? ""}`).join("\n");
}

/** One change as a unified diff. Codex sends an added or deleted file as its bare content. */
function changeDiff(change: CodexChange, projectPath: string): string {
  const shown = (file: string) => pathInProject(file, projectPath);
  const file = change.path ?? "";
  const movedTo = change.kind?.move_path;
  const body = (movedTo ? (change.diff ?? "").replace(`\n\nMoved to: ${movedTo}`, "") : (change.diff ?? "")).replace(/\n$/, "");
  const whole = (sign: string, range: (count: number) => string) => {
    const lines = body ? body.split("\n") : [];
    return lines.length > 0 ? [`@@ ${range(lines.length)} @@`, ...lines.map((line) => sign + line)] : [];
  };
  const lines =
    change.kind?.type === "add"
      ? ["--- /dev/null", `+++ b/${shown(file)}`, ...whole("+", (n) => `-0,0 +1,${n}`)]
      : change.kind?.type === "delete"
        ? [`--- a/${shown(file)}`, "+++ /dev/null", ...whole("-", (n) => `-1,${n} +0,0`)]
        : [`--- a/${shown(file)}`, `+++ b/${shown(movedTo ?? file)}`, ...(body ? [body] : [])];
  return lines.join("\n");
}

/** Why Codex made no picture, or nothing when it did. */
function imageFailure(item: CodexItem): string | undefined {
  const failure = item.failure as { type?: string; resetsAt?: number | null } | null | undefined;
  if (failure?.type === "usageLimitExceeded") {
    const until = failure.resetsAt ? ` It resets ${new Date(failure.resetsAt * 1000).toLocaleString()}.` : "";
    return `Your OpenAI plan has no more images for now.${until}`;
  }
  return failure || item.status === "failed" ? "OpenAI did not make this image." : undefined;
}

/** What an item did. */
export function codexItemResult(item: CodexItem, projectPath: string): { output: string; isError?: boolean } {
  const exitCode = typeof item.exitCode === "number" ? item.exitCode : 0;
  const isError = item.status === "failed" || item.status === "declined" || exitCode !== 0;
  const parts: string[] = [];
  if (item.type === "commandExecution") {
    if (typeof item.aggregatedOutput === "string") parts.push(item.aggregatedOutput);
    if (exitCode !== 0) parts.push(`[exit code ${exitCode}]`);
  } else if (item.type === "imageGeneration") {
    const failure = imageFailure(item);
    return { output: failure ?? "", ...(failure ? { isError: true } : {}) };
  } else if (item.type === "fileChange") {
    parts.push(...((item.changes ?? []) as CodexChange[]).map((c) => changeDiff(c, projectPath)));
  } else {
    const error = item.error as { message?: string } | null | undefined;
    const result = item.result as { content?: unknown } | null | undefined;
    const content = result?.content ?? item.contentItems;
    if (error?.message) parts.push(error.message);
    if (Array.isArray(content)) {
      parts.push(...content.map((c: { text?: string }) => (typeof c?.text === "string" ? c.text : JSON.stringify(c))));
    }
  }
  if (item.status === "declined") parts.push("[declined]");
  return { output: parts.join("\n"), ...(isError ? { isError: true } : {}) };
}
