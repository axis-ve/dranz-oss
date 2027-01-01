import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readRegularFileInside } from "@dranz-oss/handoff/permissions";
import {
  ProviderError,
  type MadeImage,
  type MakeImageRequest,
  type ProviderAdapter,
} from "@dranz-oss/protocol";

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** What kind of picture these bytes are. Goes by the bytes, because a name or a header can say anything. */
export function imageTypeOf(
  bytes: Uint8Array,
): "image/png" | "image/jpeg" | "image/webp" | undefined {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\x89PNG")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  return head.startsWith("RIFF") && head.slice(8) === "WEBP"
    ? "image/webp"
    : undefined;
}

const asImage = (bytes: Buffer): MadeImage | undefined => {
  const mimeType = imageTypeOf(bytes);
  return mimeType && bytes.byteLength <= MAX_IMAGE_BYTES
    ? { bytes, mimeType }
    : undefined;
};

export const imageFromBase64 = (data: string): MadeImage | undefined =>
  data.length > MAX_IMAGE_BYTES * 1.4
    ? undefined
    : asImage(
        Buffer.from(
          data.replace(/^data:image\/[\w.+-]+;base64,/, ""),
          "base64",
        ),
      );

/** Reads a picture an agent saved, only from the folder it keeps them in. */
export function imageFromFile(
  folder: string,
  file: string,
): MadeImage | undefined {
  try {
    return asImage(readRegularFileInside(folder, file, MAX_IMAGE_BYTES));
  } catch {
    return undefined;
  }
}

/** Notices each new picture in a folder once, when it is written to the end. */
export class PictureFolder {
  /** The size at the last look. A file that still grows is not finished. */
  private readonly sizes = new Map<string, number>();
  private readonly given = new Set<string>();

  constructor(private readonly folder: string) {}

  /** `settled` when nothing writes there anymore, so a size need not be seen twice. */
  finished(settled = false): MadeImage[] {
    let names: string[];
    try {
      names = fs
        .readdirSync(this.folder)
        .filter(
          (name) =>
            /\.(?:png|jpe?g|webp)$/i.test(name) && !this.given.has(name),
        );
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      const file = path.join(this.folder, name);
      const size = fs.lstatSync(file, { throwIfNoEntry: false })?.size ?? 0;
      const same = this.sizes.get(name) === size;
      this.sizes.set(name, size);
      if (size === 0 || (!same && !settled)) return [];
      this.given.add(name);
      return imageFromFile(this.folder, file) ?? [];
    });
  }
}

const askFor = ({ prompt, aspectRatio }: MakeImageRequest) =>
  [
    `Make exactly one image with your image generation tool${aspectRatio ? `, in the shape ${aspectRatio}` : ""}.`,
    "Follow the description closely and add nothing it does not ask for.",
    "Do not run commands, and do not read or write files. Stop when the image is made.",
    `\nDescription:\n${prompt}`,
  ].join(" ");

/**
 * Has a coding agent make one picture with the sign-in it has. It works in an empty folder, everything it asks for is
 * refused, and it is stopped as soon as the picture is there.
 */
export async function imageThroughTurn(
  adapter: Pick<ProviderAdapter, "id" | "label" | "runTurn">,
  req: MakeImageRequest,
): Promise<MadeImage> {
  const folder = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "dranz-image-")),
  );
  const done = new AbortController();
  let made: MadeImage | undefined,
    problem = "";
  try {
    const { text } = await adapter.runTurn(
      {
        threadId: "image",
        projectId: "image",
        projectPath: folder,
        branch: "workspace",
        pin: {
          provider: adapter.id,
          model: req.model ?? "",
          pinned: true,
          allowFallback: false,
        },
        prompt: askFor(req),
        permissionMode: "ask",
        keepSession: false,
        signal: req.signal
          ? AbortSignal.any([req.signal, done.signal])
          : done.signal,
      },
      {
        onImage: (image) => {
          made ??= image;
          done.abort();
        },
        onToolResult: ({ name, isError, output }) => {
          if (name === "generate_image" && isError && output) problem = output;
        },
        onPermissionRequest: async () => ({
          approved: false,
          reason: "Only the image is wanted.",
        }),
      },
    );
    if (made) return made;
    const said = problem || text.trim().slice(0, 400);
    throw new ProviderError(
      said ||
        `${adapter.label} made no image. Try again, or describe it differently.`,
      { code: "provider_error", provider: adapter.id, retryable: true },
    );
  } catch (err) {
    if (made && !req.signal?.aborted) return made;
    throw err;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
