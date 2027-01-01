import type { ApprovalRequest } from "@dranz-oss/protocol";
import { compareTexts, type DiffFile } from "./diff.js";

export interface ApprovalFile extends DiffFile {
  /** One fact beside the path: "New file", "Whole file". */
  summary?: string;
}

/** What an approval is about, in the form a person can judge. */
export type ApprovalView =
  | { kind: "text"; text: string }
  /** `cut` means the provider sent only the beginning. Say so: the rest is not on screen. */
  | { kind: "files"; files: ApprovalFile[]; cut: boolean }
  | { kind: "fields"; fields: Array<{ name: string; value: string }>; cut: boolean };

const CUT = /\n\[truncated\]$/;
type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads JSON, also when its end was cut off: what is open is closed, so the part that arrived can be shown. */
function readJson(text: string): { value: Fields; cut: boolean } | null {
  const cut = CUT.test(text);
  const body = text.replace(CUT, "");
  const ends = cut ? ['"}', "}", '"}]}', "}]}", "]}", '"]}', '": ""}', '": ""}]}', '""}', '""}]}', "null}"] : [""];
  // A cut can fall inside an escape such as \\u00e9, or right after a comma.
  const start = cut ? body.replace(/\\(?:u[\da-f]{0,3})?$/i, "") : body;
  for (const head of cut ? [start, start.replace(/,\s*$/, "")] : [start]) {
    for (const end of ends) {
      try {
        const value: unknown = JSON.parse(head + end);
        return isFields(value) ? { value, cut } : null;
      } catch {
        // Not this ending.
      }
    }
  }
  return null;
}

/** A path from the project's folder on. One outside it, or that climbs out of it, stays whole. */
export function projectPath(path: string, root: string): string {
  const base = root.replace(/[\\/]+$/, "");
  if (!base || !(path.startsWith(`${base}/`) || path.startsWith(`${base}\\`))) return path;
  const inside = path.slice(base.length + 1);
  return inside.split(/[\\/]/).includes("..") ? path : inside;
}

const EDIT_TOOL = /^(edit|multi_?edit|write|edit_?file|write_?file)$/i;
const EDIT_KEYS = new Set(["old_string", "new_string", "target", "replacement", "replace_all"]);
const FILE_KEYS = new Set(["file_path", "path", "content", "edits", ...EDIT_KEYS]);
const both = (input: Fields, one: string, other: string) => input[one] !== undefined && input[other] !== undefined;
const only = (input: Fields, keys: Set<string>) => Object.keys(input).every((key) => keys.has(key));

/**
 * The file edits of Claude Code's Edit, MultiEdit and Write, and of the kit's own tools. Null when a diff would leave
 * something out, such as a second path or an edit beside a list of them. All of it is then shown as named values.
 */
function editedFile(input: Fields, root: string, previousText?: string): ApprovalFile | null {
  if (!only(input, FILE_KEYS) || both(input, "file_path", "path")) return null;
  const path = input.file_path ?? input.path;
  if (typeof path !== "string") return null;
  const name = projectPath(path, root);
  if (typeof input.content === "string") {
    if (!only(input, new Set(["file_path", "path", "content"]))) return null;
    const summary = previousText === undefined ? "Whole file" : previousText === "" ? "New file" : previousText === input.content ? "No change" : undefined;
    return { path: name, lines: compareTexts(previousText ?? "", input.content), summary, defaultOpen: true };
  }
  const { file_path: _filePath, path: _path, edits: list, ...single } = input;
  if (list !== undefined && Object.keys(single).length > 0) return null;
  const edits: unknown[] = list === undefined ? [single] : Array.isArray(list) ? list : [];
  const isEdit = (edit: unknown): edit is Fields => {
    if (!isFields(edit) || !only(edit, EDIT_KEYS) || both(edit, "old_string", "target") || both(edit, "new_string", "replacement")) return false;
    const texts = [edit.old_string ?? edit.target, edit.new_string ?? edit.replacement].filter((text) => text !== undefined && text !== null);
    return texts.length > 0 && texts.every((text) => typeof text === "string") && (edit.replace_all === undefined || typeof edit.replace_all === "boolean");
  };
  if (edits.length === 0 || !edits.every(isEdit)) return null;
  const lines = edits.flatMap((edit, i) => [
    ...(i > 0 ? [{ kind: "hunk" as const, number: null, text: "" }] : []),
    ...compareTexts(String(edit.old_string ?? edit.target ?? ""), String(edit.new_string ?? edit.replacement ?? "")),
  ]);
  return { path: name, lines, ...(edits.some((edit) => edit.replace_all === true) ? { summary: "Every match" } : {}), defaultOpen: true };
}

const CODEX = { add: "New file", delete: "Deleted", update: undefined, change: undefined };

/** Codex names each file on a line of its own, "add /path", with its content or its diff below. */
function codexFiles(text: string, root: string): ApprovalFile[] | null {
  const header = /^(add|delete|update|change) ((?:\/|[A-Za-z]:\\).+)$/gm;
  const heads = [...text.matchAll(header)];
  // Words before the first file would be left out, so with any there the text is shown as it is.
  if (heads.length === 0 || text.slice(0, heads[0]!.index).trim()) return null;
  return heads.map((head, i) => {
    const kind = head[1] as keyof typeof CODEX;
    const body = text.slice(head.index + head[0].length + 1, heads[i + 1]?.index).replace(/\n$/, "");
    return {
      path: projectPath(head[2]!, root),
      summary: CODEX[kind],
      defaultOpen: true,
      ...(kind === "add"
        ? { lines: compareTexts("", body) }
        : kind === "delete"
          ? { lines: compareTexts(body, "") }
          : { diffText: body }),
    };
  });
}

const fieldName = (key: string) => {
  const words = key.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function fieldsOf(input: Fields, parent = ""): Array<{ name: string; value: string }> {
  return Object.entries(input).flatMap(([key, value]) => {
    const name = parent ? `${parent}, ${fieldName(key).toLowerCase()}` : fieldName(key);
    if (isFields(value) && Object.keys(value).length > 0) return fieldsOf(value, name);
    if (Array.isArray(value) && value.some((item) => typeof item === "object" && item !== null)) {
      return value.flatMap((item, i) =>
        isFields(item) ? fieldsOf(item, `${name} ${i + 1}`) : [{ name: `${name} ${i + 1}`, value: String(item) }],
      );
    }
    const text = Array.isArray(value)
      ? value.map(String).join("\n")
      : typeof value === "boolean"
        ? (value ? "Yes" : "No")
        : isFields(value) || value === null ? "" : String(value);
    return [{ name, value: text || "Empty" }];
  });
}

const isShell = (request: ApprovalRequest) => /^(bash|shell|run_shell|exec\w*)$/i.test(request.toolName);

/** What the card is called. A command stands in full below, so its name need not repeat it. */
export const approvalTitle = (request: ApprovalRequest): string =>
  isShell(request) && request.title.startsWith("Run ") ? "Run a command" : request.title;

// The same words as `USUAL_REASONS` in @dranz-oss/protocol. A test keeps them equal.
const USUAL: Array<string | undefined> = ["Runs a command.", "Edits a file in this folder."];
/** Why it is asked, when that says more than the request itself. */
export const approvalReason = (reason: string | undefined): string | undefined => (USUAL.includes(reason) ? undefined : reason);

/** Turns what a provider sent into edits, named values, or the text as it is. */
export function approvalView(request: ApprovalRequest): ApprovalView {
  const { detail, projectPath: root } = request;
  // A command is read letter by letter, so it is never dressed up. Codex asks for the network under the same name.
  if (isShell(request) && !request.title.startsWith("Network access")) return { kind: "text", text: detail };

  // Codex puts its reason first. The dock shows the reason already.
  const text = request.reason && detail.startsWith(`${request.reason}\n\n`) ? detail.slice(request.reason.length + 2) : detail;
  const json = text.startsWith("{") ? readJson(text) : null;
  if (json) {
    const file = EDIT_TOOL.test(request.toolName) ? editedFile(json.value, root, json.cut ? undefined : request.previousText) : null;
    if (file) return { kind: "files", files: [file], cut: json.cut };
    const fields = fieldsOf(json.value);
    return fields.length > 0 ? { kind: "fields", fields, cut: json.cut } : { kind: "text", text: "No details were given." };
  }
  const files = /^(edit|apply_patch|file_?change)/i.test(request.toolName) ? codexFiles(text.replace(CUT, ""), root) : null;
  return files ? { kind: "files", files, cut: CUT.test(text) } : { kind: "text", text: detail };
}
