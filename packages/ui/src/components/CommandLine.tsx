"use client";

import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { escapeHiddenText } from "../lib/hidden-text.js";
import { CopyButton } from "./CopyButton.js";
import { PathText, Truncate } from "./Text.js";

export interface CommandLineProps extends Omit<ComponentProps<"div">, "children"> {
  /** The whole command or address. This is what gets copied, however much of it shows. */
  command: string;
  /** Show all of it on as many lines as it needs. Only for an opened detail. */
  wrap?: boolean;
  /** Called once the command is on the clipboard. */
  onCopied?: (command: string) => void;
}

/** One command on one line, cut at the end, with a button that copies all of it. An address is not code, so it is set as text. */
export function CommandLine({ command, wrap = false, onCopied, className, ...rest }: CommandLineProps) {
  const shown = escapeHiddenText(command);
  return (
    <div data-slot="command-line" className={cn("flex min-w-0 gap-2 text-xs text-foreground", wrap ? "items-start" : "items-center", className)} {...rest}>
      {/^[a-z]+:\/\/\S+$/i.test(command) ? (
        // The end of a query is usually a key, so what helps is the address before it.
        command.includes("?") ? (
          <Truncate className="flex-1 py-2">{shown}</Truncate>
        ) : (
          <PathText path={shown} className="flex-1 py-2" />
        )
      ) : (
        <code className="min-w-0 flex-1 py-2 font-mono text-xs tracking-normal" /* mono-ok: the command itself */>
          {wrap ? <span className="block whitespace-pre-wrap wrap-anywhere">{shown}</span> : <Truncate>{shown}</Truncate>}
        </code>
      )}
      <CopyButton value={shown} label={`Copy ${shown}`} onCopied={onCopied} iconOnly flush="end" className="focus-visible:-outline-offset-2" />
    </div>
  );
}
