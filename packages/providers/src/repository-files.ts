import fs from "node:fs";
import path from "node:path";
import { readRegularFileInside } from "@dranz-oss/handoff/permissions";

/** `from` and every folder above it, nearest first. */
export function foldersUpFrom(from: string): string[] {
  const folders = [path.resolve(from)];
  for (let up = path.dirname(folders[0]!); up !== folders.at(-1); up = path.dirname(up)) folders.push(up);
  return folders;
}

/** The nearest folder at or above `from` that holds a Git repository, or `from` itself. */
export function repositoryRoot(from: string): string {
  return foldersUpFrom(from).find((dir) => fs.existsSync(path.join(dir, ".git"))) ?? path.resolve(from);
}

/** Reads a file of the repository. A link to another file in `root` is followed, one that leads out of it is not. */
export function readRepositoryFile(root: string, file: string): string | undefined {
  try {
    return readRegularFileInside(root, file, 2 * 1024 * 1024).toString("utf8");
  } catch {
    return undefined;
  }
}
