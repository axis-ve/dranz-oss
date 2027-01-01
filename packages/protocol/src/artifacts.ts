import { z } from "zod";

/** Checks an `ArtifactKind`. */
export const ArtifactKindSchema = z.enum([
  "image",
  "pdf",
  "diff",
  "log",
  "screenshot",
  "file_slice",
]);
/** What a saved file is: a screenshot, a log, a diff and so on. */
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

/** Checks an `ArtifactRef`. */
export const ArtifactRefSchema = z.object({
  id: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  kind: ArtifactKindSchema,
  mimeType: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  localPath: z.string().min(1),
  label: z.string().min(1),
  captionSummary: z.string().optional(),
  createdAt: z.string().min(1),
});
/** A saved file: its hash, type, size and where it is. */
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

/** Checks a `DeliveredArtifact`. */
export const DeliveredArtifactSchema = ArtifactRefSchema.extend({
  deliveryMode: z.enum(["native_media", "caption_reference"]),
});
/** A saved file as another agent receives it: the image itself, or a description when that agent cannot see images. */
export type DeliveredArtifact = z.infer<typeof DeliveredArtifactSchema>;
