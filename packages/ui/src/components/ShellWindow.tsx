"use client";

import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { CommandLine } from "./CommandLine.js";

export interface ShellWindowProps extends Omit<ComponentProps<"ul">, "children"> {
  /** The commands or addresses, one to a line. */
  items: string[];
  /** Called once a command is on the clipboard. */
  onCopied?: (command: string) => void;
}

/** A dark window of commands to copy. It stays dark on a light page. */
export function ShellWindow({ items, onCopied, className, ...rest }: ShellWindowProps) {
  return (
    <ul
      data-slot="shell-window"
      data-theme="night"
      className={cn("m-0 w-full min-w-0 list-none divide-y divide-border overflow-clip rounded-lg bg-(--glass) p-0 text-foreground", className)}
      {...rest}
    >
      {items.map((command, i) => (
        <li key={`${i}-${command}`}>
          <CommandLine command={command} onCopied={onCopied} className="px-3" />
        </li>
      ))}
    </ul>
  );
}
