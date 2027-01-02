import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findSensitivePath, isInside } from "@dranz-oss/handoff/permissions";
import type { ArtifactRef } from "@dranz-oss/protocol";
import { PRIVATE_IN_HOME, privateFolders } from "./sandbox.js";

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Writes paths inside `folder` as they are seen from it: `src/a.ts`, or `.` for the folder itself. */
export function fromFolder(text: string, folder: string): string {
  // Not in the middle of another path, and not `folder-2`.
  const start = `(?<![\\w./\\\\-])${escaped(folder)}`;
  return text.replace(new RegExp(`${start}[\\\\/]+(?=[^\\s"'\`;&|)])`, "g"), "").replace(new RegExp(`${start}[\\\\/]*(?![\\w.-])`, "g"), ".");
}

/** The same for a command. One that moves to another folder or holds several lines stays as it is: there the short form could mislead. */
export function commandFromFolder(command: string, folder: string): string {
  const short = fromFolder(command, folder);
  const moves = [...short.matchAll(/(?:^|[\s;&|("'])(?:cd|chdir|pushd|sl|set-location)\s+(\S+)/gi)].some(([, to]) => !/^["']?\.["']?[;)]?$/.test(to!));
  return moves || command.includes("\n") ? command : short;
}

/** The input of a tool as JSON, with short paths in the fields that hold one. What it writes stays as it is. */
export function jsonFromFolder(json: string, folder: string): string {
  try {
    const input = JSON.parse(json) as unknown;
    if (!input || typeof input !== "object" || Array.isArray(input)) return json;
    const short = Object.entries(input).map(([key, value]) => [key, typeof value === "string" && /path|file|folder|dir|cwd/i.test(key) ? fromFolder(value, folder) : value]);
    return JSON.stringify(Object.fromEntries(short), null, 2);
  } catch {
    return json;
  }
}

/** The same place in another folder, when `file` is inside `from`. */
export function movePath(file: string, from: string, to: string): string {
  const rest = path.relative(from, file);
  return path.isAbsolute(file) && !rest.startsWith("..") && !path.isAbsolute(rest) ? path.join(to, rest) + (/[\\/]$/.test(file) && rest ? path.sep : "") : file;
}

/** The path from the project on, with `/` as Git writes it. One outside the project stays whole. Agents follow links, so both spellings count. */
export function pathInProject(file: string, projectPath: string): string {
  const real = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : projectPath;
  const inside = [projectPath, real].map((root) => path.relative(root, file)).find((p) => p && p.split(path.sep)[0] !== ".." && !path.isAbsolute(p));
  return inside?.split(path.sep).join("/") ?? file;
}

const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

function knownBlobDirs(home = os.homedir()): string[] {
  const roots = [
    ...privateFolders(),
    path.join(home, ".dranz"),
    path.join(home, ".dranz-oss"),
    path.join(home, ".cloaky-base"),
  ];
  const out: string[] = [];
  for (const r of roots) {
    const blobs = path.join(path.resolve(r), "blobs");
    if (fs.existsSync(blobs)) {
      try { out.push(fs.realpathSync.native(blobs)); } catch { /* ignore */ }
    }
  }
  return out;
}

/** Canonical roots allowed to supply attached images for a provider turn (project checkout + app artifact blobs). */
export function allowedImageRoots(projectPath?: string, extraRoots?: readonly string[]): string[] {
  const out = new Set<string>(knownBlobDirs());
  for (const candidate of [projectPath, ...(extraRoots ?? [])]) {
    if (!candidate || !fs.existsSync(candidate)) continue;
    try { out.add(fs.realpathSync.native(candidate)); } catch { /* ignore */ }
  }
  return [...out];
}

/** Reads an attached image without following symlinks (`O_NOFOLLOW`, which Windows lacks) and rejects non-regular or oversized files. */
export function readImageFileSafe(localPath: string): Buffer {
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(localPath, fs.constants.O_RDONLY | noFollow);
  try {
    // A link has a number of its own, other than that of the file it leads to.
    if (!noFollow && fs.lstatSync(localPath, { bigint: true }).ino !== fs.fstatSync(fd, { bigint: true }).ino) throw new Error(`Refusing to follow a link: ${localPath}`);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_IMAGE_BYTES) throw new Error(`Refusing non-regular or oversized image artifact: ${localPath}`);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Attached image artifacts whose canonical (`realpathSync.native`) non-symlink file is non-sensitive and inside `allowedRoots` when given. */
export const readableImages = (artifacts?: ArtifactRef[], allowedRoots?: readonly string[]): ArtifactRef[] =>
  readableFiles((artifacts ?? []).filter((art) => art.mimeType.startsWith("image/")), allowedRoots);

/** The most of one attached text that a model gets. */
const MAX_ATTACHED_CHARS = 100_000;

/** What is attached to a message besides images, as text for the model. A kind it can't read is named, so nobody waits for an answer about it. */
export function attachedText(artifacts: readonly ArtifactRef[]): string {
  const files = artifacts.filter((art) => !art.mimeType.startsWith("image/"));
  const readable = new Set(readableFiles(files).map((art) => art.id));
  return files.map((art) => {
    const name = art.label.replace(/[\r\n]+/g, " ");
    let text: string | undefined;
    try { text = readable.has(art.id) ? new TextDecoder("utf-8", { fatal: true }).decode(readImageFileSafe(art.localPath)) : undefined; } catch { /* Not text, or gone. */ }
    if (text === undefined || text.includes("\0")) return `[The user attached "${name}", but its contents can't be read here. Say so, and ask for it as text if you need it.]`;
    const cut = text.length > MAX_ATTACHED_CHARS ? `\n[Cut here. The file has ${text.length} characters.]` : "";
    return `[The user attached "${name}"]\n${text.slice(0, MAX_ATTACHED_CHARS)}${cut}\n[End of "${name}"]`;
  }).join("\n\n");
}

function readableFiles(artifacts: ArtifactRef[], allowedRoots?: readonly string[]): ArtifactRef[] {
  const home = os.homedir();
  const privRoots = PRIVATE_IN_HOME.map((p) => path.resolve(home, ...p.split("/")));
  const blobDirs = knownBlobDirs(home);
  const canonicalRoots = allowedRoots && allowedRoots.length > 0
    ? allowedRoots.flatMap((r) => {
        if (!r || !fs.existsSync(r)) return [];
        try { return [fs.realpathSync.native(r)]; } catch { return []; }
      })
    : undefined;
  return artifacts.filter((art) => {
    if (!art.localPath) return false;
    try {
      const st = fs.lstatSync(art.localPath);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_IMAGE_BYTES) return false;
      const real = fs.realpathSync.native(art.localPath);
      if (findSensitivePath(real) || findSensitivePath(art.localPath)) return false;
      const inKnownBlobs = blobDirs.some((b) => isInside(real, b));
      if (!inKnownBlobs) {
        if (privRoots.some((p) => real === p || real.startsWith(p + path.sep))) return false;
        if (real.startsWith("/etc/") || real.startsWith("/private/etc/")) return false;
      }
      if (canonicalRoots && !canonicalRoots.some((root) => isInside(real, root))) return false;
      return true;
    } catch {
      return false;
    }
  });
}
