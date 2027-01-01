"use client";

import { memo } from "react";
import type { Components } from "react-markdown";
import { cn } from "../lib/cn.js";
import { later } from "../lib/later.js";

export interface MarkdownProps {
  /** Markdown source. HTML in it is shown as text, never run. */
  content: string;
  /**
   * Load images from other sites. Off by default: a model can be tricked into writing an image
   * address that carries private text to someone else's server. Off, such an image shows as a link.
   */
  remoteImages?: boolean;
  /** Your own elements, in react-markdown's form. They replace the kit's one by one. */
  components?: Components;
  className?: string;
}

/** Reading Markdown takes more code than the rest of a chat, so it comes with the first reply. */
export const markdownBody = later(() => import("./Markdown.body.js"));

/** GitHub-style Markdown with coloured, copyable code. Safe for text a model wrote. Re-renders only when its text changes. */
export const Markdown = memo(function Markdown({ className, ...text }: MarkdownProps) {
  const body = markdownBody.use();
  return (
    <div
      data-slot="markdown"
      className={cn(
        "w-full min-w-0 text-sm leading-6 text-card-foreground wrap-anywhere [&>:first-child]:mt-0 [&>:last-child]:mb-0",
        !body && "whitespace-pre-wrap",
        className,
      )}
    >
      {body ? <body.MarkdownBody {...text} /> : text.content}
    </div>
  );
});
