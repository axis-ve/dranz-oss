/** A file that goes with a message. */
export interface MessageAttachment {
  id: string;
  /** The file's name. */
  label: string;
  /** An image with a `url` shows as a picture. */
  mimeType?: string;
  /** Where the file can be read. */
  url?: string;
  /** The size of a picture in pixels, so its place is kept while it loads. */
  width?: number;
  height?: number;
}
