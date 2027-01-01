import type { ComponentProps } from "react";
import type { MessageAttachment } from "../lib/attachments.js";
import { cn } from "../lib/cn.js";
import { isOwnImage } from "../lib/urls.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface MessageAttachmentsProps extends Omit<ComponentProps<"ul">, "children"> {
  items: MessageAttachment[];
  /** Makes each file a button. */
  onOpen?: (file: MessageAttachment) => void;
  /** Load pictures from other sites. Off by default, as in `Markdown`: such a picture is shown by name. */
  remoteImages?: boolean;
  /** Shows each picture whole, in its own shape. Left out, they are cut to one small size. */
  whole?: boolean;
}

/** Images as pictures, everything else by name. */
export function MessageAttachments({ items, onOpen, remoteImages = false, whole = false, className, ...rest }: MessageAttachmentsProps) {
  if (items.length === 0) return null;
  return (
    <ul data-slot="message-attachments" className={cn("m-0 flex max-w-full min-w-0 list-none flex-wrap gap-2 p-0", className)} {...rest}>
      {items.map((file) => {
        const picture = file.mimeType?.startsWith("image/") && file.url && (remoteImages || isOwnImage(file.url));
        const look = cn(
          "block max-w-full overflow-clip rounded-md border border-border text-left",
          !picture && "flex h-8 items-center gap-2 bg-background px-2 text-xs text-foreground",
          onOpen && "cursor-pointer transition-colors hover:border-input",
        );
        const inside = picture ? (
          <img
            src={file.url} alt={file.label} width={file.width} height={file.height}
            className={cn("block max-w-full", whole ? "h-auto max-h-96 w-auto" : "max-h-48 w-72 object-cover")}
          />
        ) : (
          <>
            <Sign name="file" />
            <Truncate>{file.label}</Truncate>
          </>
        );
        return (
          <li key={file.id} className="flex max-w-full min-w-0">
            {onOpen ? (
              <button type="button" className={look} onClick={() => onOpen(file)}>
                {inside}
              </button>
            ) : (
              <div className={look}>{inside}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
