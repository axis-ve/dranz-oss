export interface FolderView {
  folders: string[];
  files: string[];
}

/** What stands directly in a folder: "" is the top. Names only, folders without what is in them. */
export function inFolder(all: readonly string[], folder: string): FolderView {
  const start = folder ? `${folder}/` : "";
  const folders = new Set<string>();
  const files: string[] = [];
  for (const path of all) {
    if (!path.startsWith(start)) continue;
    const rest = path.slice(start.length);
    const slash = rest.indexOf("/");
    if (slash < 0) files.push(rest);
    else folders.add(rest.slice(0, slash));
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  return { folders: [...folders].sort(byName), files: files.sort(byName) };
}

/** Files whose path has every word that was typed. A fit in the file's own name comes first, then the shorter path. */
export function findFiles(all: readonly string[], query: string, most = 100): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const rank = (path: string) => {
    const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    return name.startsWith(words[0]!) ? 0 : name.includes(words[0]!) ? 1 : 2;
  };
  return all
    .filter((path) => { const low = path.toLowerCase(); return words.every((word) => low.includes(word)); })
    .sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b))
    .slice(0, most);
}
