"use client";

import { useMemo, type ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { highlighter } from "../lib/highlighter.js";
import { CopyButton } from "./CopyButton.js";
import { Truncate } from "./Text.js";

/** A command, flag or value inside a sentence. */
export function InlineCode({ className, ...rest }: ComponentProps<"code">) {
  return (
    <code
      data-slot="inline-code"
      className={cn("rounded-sm bg-muted px-1 py-0.5 font-mono text-xs tracking-normal text-foreground wrap-anywhere", className)} // mono-ok: inline code
      {...rest}
    />
  );
}

export interface CodeBlockProps extends Omit<ComponentProps<"div">, "children"> {
  code: string;
  /** A language name or file ending, such as "ts" or "bash". Unknown ones show without colour. */
  language?: string | null;
  /** Replaces the language in the bar, for example with a file name. */
  title?: string;
  /** Break long lines instead of scrolling sideways. */
  wrap?: boolean;
  /** Leave out the bar and its copy button. */
  bare?: boolean;
}

/** Code with a bar that names it and copies all of it. */
export function CodeBlock({ code, language, title, wrap = false, bare = false, className, ...rest }: CodeBlockProps) {
  const colours = highlighter.use(Boolean(language));
  const coloured = useMemo(() => colours?.highlightCode(code, language) ?? code, [colours, code, language]);
  return (
    <div data-slot="code-block" className={cn("flex w-full min-w-0 flex-col overflow-clip rounded-md bg-secondary text-foreground", className)} {...rest}>
      {bare ? null : (
        <div className="flex h-8 shrink-0 items-center justify-between gap-3 border-b border-border pl-3 text-xs text-muted-foreground">
          <Truncate>{title ?? language ?? "Text"}</Truncate>
          <CopyButton value={code} className="text-xs font-normal focus-visible:-outline-offset-2" />
        </div>
      )}
      {/* Focusable, because a block that scrolls must scroll from the keyboard too. */}
      <pre
        tabIndex={0}
        role="group"
        aria-label={title ?? "Code"}
        className={cn(
          "m-0 min-h-0 overflow-auto p-3 font-mono text-xs leading-5 tracking-normal focus-visible:-outline-offset-2", // mono-ok: code block
          wrap && "whitespace-pre-wrap wrap-anywhere",
        )}
      >
        <code className="text-xs font-[inherit]">{coloured}</code>
      </pre>
    </div>
  );
}
