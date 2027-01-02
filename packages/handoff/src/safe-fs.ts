import fs from "node:fs";
import path from "node:path";
import { findSensitivePath, isInside, knowShareOf, onOtherComputer, physicalPath, relativePath } from "./path-scope.js";

/** Maps `filePath` into `rootReal` if it was given relative to `root` (handles macOS `/var` -> `/private/var` & `/tmp` -> `/private/tmp`). */
function normalizeUnderRoot(root: string, rootReal: string, filePath: string): { abs: string; rel: string } {
  const rootResolved = path.resolve(root);
  let abs: string;
  if (!path.isAbsolute(filePath)) {
    abs = path.resolve(rootReal, filePath);
  } else {
    const resolved = path.resolve(filePath);
    const relFromLogical = path.relative(rootResolved, resolved);
    abs = relFromLogical !== ".." && !relFromLogical.startsWith(`..${path.sep}`) && !path.isAbsolute(relFromLogical)
      ? path.resolve(rootReal, relFromLogical)
      : resolved;
  }
  return { abs, rel: path.relative(rootReal, abs) };
}

// Darwin's O_NOFOLLOW_ANY, which Node does not name: refuses a link anywhere in the path, not only at its end.
const NO_LINKS = process.platform === "darwin" ? 0x20000000 : (fs.constants.O_NOFOLLOW ?? 0);
const NO_WAITING = fs.constants.O_NONBLOCK ?? 0;
const OPEN_FILES = fs.existsSync("/proc/self/fd") ? "/proc/self/fd" : undefined;

/**
 * Opens a regular file for reading. `check` is given the place the path leads to, past every link, and throws when that
 * place may not be read. What was opened is then compared with that place, so swapping a folder for a link in between gains nothing.
 */
export function openRegularFile(file: string, check: (real: string) => void): number {
  const name = path.basename(file);
  const real = fs.realpathSync.native(file);
  check(real);
  const fd = fs.openSync(real, fs.constants.O_RDONLY | NO_LINKS | NO_WAITING);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile()) throw new Error(`Not a regular file: ${name}`);
    const now = fs.realpathSync.native(OPEN_FILES ? path.join(OPEN_FILES, String(fd)) : real);
    const there = fs.statSync(now, { bigint: true });
    if (now !== real || there.ino !== opened.ino || (process.platform !== "win32" && there.dev !== opened.dev)) {
      throw new Error(`The file changed while it was being opened. Try again: ${name}`);
    }
    return fd;
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}

/** Opens a regular file inside `root`. A link may lead to it, unless it hides that the file may hold passwords or keys. */
export function openRegularFileInside(root: string, filePath: string): number {
  knowShareOf(root);
  const rootReal = fs.realpathSync.native(path.resolve(root));
  const { abs, rel } = normalizeUnderRoot(root, rootReal, filePath);
  if (onOtherComputer(abs)) throw new Error(`Path escapes allowed directory: ${path.basename(filePath)}`);
  return openRegularFile(abs, (real) => {
    if (!isInside(real, rootReal)) throw new Error(`Path escapes allowed directory: ${path.basename(filePath)}`);
    if (findSensitivePath(`/${relativePath(rootReal, real)}`) && !findSensitivePath(`/${rel.split(path.sep).join("/")}`)) {
      throw new Error(`Leads to a file that may hold passwords or keys: ${path.basename(filePath)}`);
    }
  });
}

/** Reads a regular file inside `root`, up to `maxBytes`. */
export function readRegularFileInside(root: string, filePath: string, maxBytes?: number): Buffer {
  const fd = openRegularFileInside(root, filePath);
  try {
    if (maxBytes !== undefined && fs.fstatSync(fd).size > maxBytes) throw new Error(`File exceeds size limit (${maxBytes} bytes): ${path.basename(filePath)}`);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Verifies every existing component from `root` to `target` has no symlinks and stays inside `root`. */
export function assertNoSymlinkEscape(root: string, target: string): string {
  const rootReal = fs.realpathSync.native(path.resolve(root));
  const { abs, rel } = normalizeUnderRoot(root, rootReal, target);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Path escapes allowed directory: ${path.basename(target)}`);
  }
  let cur = rootReal;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) {
      const end = physicalPath(cur);
      throw new Error(`Symbolic link not allowed in path: ${part}${isInside(end, rootReal) ? ` is a link to ${relativePath(rootReal, end)}. Use that file or folder itself.` : ""}`);
    }
  }
  return abs;
}

/**
 * Symlink-safe regular-file writer inside `root`.
 * Verifies every ancestor component is symlink-free and inside `root`, then opens with `O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW`
 * and checks `fstat().isFile()` before writing.
 */
export function writeRegularFileInside(root: string, filePath: string, data: string | Buffer): void {
  const rootReal = fs.realpathSync.native(path.resolve(root));
  const abs = assertNoSymlinkEscape(root, filePath);
  const parent = path.dirname(abs);
  fs.mkdirSync(parent, { recursive: true });
  const parentReal = fs.realpathSync.native(parent);
  if (!isInside(parentReal, rootReal)) throw new Error(`Path escapes allowed directory: ${path.basename(filePath)}`);
  const target = path.join(parentReal, path.basename(abs));
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  if (!noFollow && fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Symbolic links are not allowed: ${path.basename(filePath)}`);
  }
  const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollow, 0o644);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`Not a regular file: ${path.basename(filePath)}`);
    fs.writeFileSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}
