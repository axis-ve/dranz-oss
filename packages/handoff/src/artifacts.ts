import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { imageSize } from "image-size";
import type { ArtifactKind, ArtifactRef } from "@dranz-oss/protocol";
import { staysInside } from "./path-scope.js";

/** The size of an image in pixels. */
export interface ImageDimensions {
  width: number;
  height: number;
}

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/x-diff": "diff",
  "application/json": "json",
};

const EXT_MIME: Record<string, string> = {
  ...Object.fromEntries(Object.entries(MIME_EXT).map(([mime, ext]) => [`.${ext}`, mime])),
  ".jpeg": "image/jpeg",
  ".patch": "text/x-diff",
};

/** The size of an image in pixels, or undefined when it cannot be read. */
export function sniffImageDimensions(buf: Buffer, _mimeType?: string): ImageDimensions | undefined {
  try {
    const { width, height } = imageSize(buf);
    return { width, height };
  } catch {
    return undefined;
  }
}

/** The MIME type for a file name. */
export function inferMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return Object.hasOwn(EXT_MIME, ext) ? EXT_MIME[ext]! : "text/plain";
}

/** What a file most likely is, from its MIME type and label. */
export function inferArtifactKind(mimeType: string, label?: string): ArtifactKind {
  if (mimeType.startsWith("image/")) {
    return label && /shot|screen|capture|ui/i.test(label) ? "screenshot" : "image";
  }
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType === "text/x-diff") return "diff";
  if (label && /log|trace|stderr|stdout/i.test(label)) return "log";
  return "file_slice";
}

const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;

/** Keeps files by their hash, so the same file is stored once. */
export class ArtifactStore {
  readonly blobsDir: string;

  constructor(dataDir: string) {
    this.blobsDir = path.join(dataDir, "blobs");
    fs.mkdirSync(this.blobsDir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      try { fs.chmodSync(this.blobsDir, 0o700); } catch { /* ignore */ }
    }
  }

  private blobPathFor(sha256: string, mimeType: string): string {
    const ext = MIME_EXT[mimeType] ?? "bin";
    const shard = sha256.slice(0, 2);
    return path.join(this.blobsDir, shard, `${sha256}.${ext}`);
  }

  putBuffer(input: {
    data: Buffer;
    mimeType: string;
    label: string;
    kind?: ArtifactKind;
    captionSummary?: string;
    id?: string;
  }): ArtifactRef {
    const sha256 = crypto.createHash("sha256").update(input.data).digest("hex");
    const targetPath = this.blobPathFor(sha256, input.mimeType);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(targetPath)) {
      fs.writeFileSync(targetPath, input.data, { mode: 0o600 });
    }
    const dims = input.mimeType.startsWith("image/")
      ? sniffImageDimensions(input.data, input.mimeType)
      : undefined;

    return {
      id: input.id ?? `art_${sha256.slice(0, 12)}`,
      sha256,
      kind: input.kind ?? inferArtifactKind(input.mimeType, input.label),
      mimeType: input.mimeType,
      byteSize: input.data.byteLength,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      localPath: targetPath,
      label: input.label,
      ...(input.captionSummary ? { captionSummary: input.captionSummary } : {}),
      createdAt: new Date().toISOString(),
    };
  }

  putFile(filePath: string, opts?: { label?: string; kind?: ArtifactKind; captionSummary?: string; maxBytes?: number }): ArtifactRef {
    const resolved = path.resolve(filePath);
    const maxBytes = opts?.maxBytes ?? MAX_ARTIFACT_BYTES;
    const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
    const nonBlock = typeof fs.constants.O_NONBLOCK === "number" ? fs.constants.O_NONBLOCK : 0;
    let fd: number | undefined;
    let data: Buffer;
    try {
      if (!noFollow) {
        const lstat = fs.lstatSync(resolved);
        if (lstat.isSymbolicLink()) throw new Error("Symbolic links cannot be attached as artifacts.");
        if (!lstat.isFile()) throw new Error("Only regular files can be attached as artifacts.");
      }
      fd = fs.openSync(resolved, fs.constants.O_RDONLY | noFollow | nonBlock);
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw new Error("Only regular files can be attached as artifacts.");
      if (st.size > maxBytes) throw new Error(`Artifact exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
      data = fs.readFileSync(fd);
      if (data.byteLength > maxBytes) throw new Error(`Artifact exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    const mimeType = inferMimeType(resolved);
    const label = opts?.label ?? path.basename(resolved);
    return this.putBuffer({
      data,
      mimeType,
      label,
      kind: opts?.kind,
      captionSummary: opts?.captionSummary,
    });
  }

  readBytes(ref: ArtifactRef): Buffer {
    const resolved = path.resolve(ref.localPath);
    if (!staysInside(this.blobsDir, resolved)) {
      throw new Error("Artifact path escapes the artifact store.");
    }
    const noFollow = fs.constants.O_NOFOLLOW ?? 0;
    const nonBlock = fs.constants.O_NONBLOCK ?? 0;
    let fd: number | undefined;
    try {
      if (!noFollow) {
        const lstat = fs.lstatSync(resolved);
        if (lstat.isSymbolicLink() || !lstat.isFile()) throw new Error("Artifact must be a regular file.");
      }
      fd = fs.openSync(resolved, fs.constants.O_RDONLY | noFollow | nonBlock);
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw new Error("Artifact must be a regular file.");
      return fs.readFileSync(fd);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
}
