/** What says most about a step, best first, by the names the supported agents give their fields. */
const TELLING = ["command", "pattern", "query", "file_path", "notebook_path", "path", "url", "goal", "prompt", "description"];
const FILES = new Set(["file_path", "notebook_path", "path"]);

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A path from the folder on. One outside it stays whole. */
function shortPath(file: string, folder: string): string {
  const base = folder.replace(/[\\/]+$/, "");
  if (!base || !/^[\\/]/.test(file.slice(base.length)) || !file.startsWith(base)) return file;
  const inside = file.slice(base.length + 1);
  return inside && !inside.split(/[\\/]/).includes("..") ? inside : file;
}

/** What a step of an agent worked on, on one line: the command, the file, the search. Give the project's folder to shorten the paths in it. */
export function stepTarget(input: unknown, folder = ""): string | undefined {
  if (!isFields(input)) return undefined;
  const line = (value: unknown) => {
    const text = Array.isArray(value) ? value.filter((v) => typeof v === "string").join(" ") : typeof value === "string" ? value : "";
    return text.replace(/\s+/g, " ").trim();
  };
  // Codex can change several files in one step.
  if (Array.isArray(input.changes)) {
    const files = input.changes.flatMap((change) => (isFields(change) && typeof change.path === "string" ? [shortPath(change.path, folder)] : []));
    if (files.length > 0) return files.join(", ");
  }
  for (const key of TELLING) {
    const told = line(input[key]);
    if (told) return FILES.has(key) ? shortPath(told, folder) : told;
  }
  return undefined;
}
