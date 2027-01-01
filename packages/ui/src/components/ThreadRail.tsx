"use client";

import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { HIGHLIGHT_SURFACE, TONE_INK } from "../lib/surfaces.js";
import type { ThreadListItem } from "../lib/threads.js";
import { Lamp } from "./Lamp.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Truncate } from "./Text.js";

/** The provider's icon, or a lamp once the thread works, waits for an answer or has something new. */
export function ThreadMark({ thread, className, ...rest }: Omit<ComponentProps<"span">, "children"> & { thread: ThreadListItem }) {
  const { lampMode = "off", tone, provider } = thread;
  return (
    <span className={cn("flex size-4 shrink-0 items-center justify-center", className)} {...rest}>
      {lampMode === "off" && provider ? <ProviderIcon provider={provider} size={16} /> : <Lamp mode={lampMode} tone={lampMode === "on" ? tone ?? "wait" : tone} />}
    </span>
  );
}

export interface ThreadRailProps extends Omit<ComponentProps<"nav">, "children"> {
  /** In the order to show them. `byUrgency` puts first what needs someone. */
  items: ThreadListItem[];
  /** The open thread's id. */
  value?: string | null;
  onValueChange: (id: string) => void;
  title?: string;
}

/** Work in progress down the side: what each thread is doing, where, and one press to be there. In a folded `AppShellRail` only their marks stay. */
export function ThreadRail({ items, value, onValueChange, title = "Threads", className, ...rest }: ThreadRailProps) {
  if (items.length === 0) return null;
  return (
    <nav data-slot="thread-rail" aria-label={title} className={cn("flex min-w-0 flex-col gap-0.5 font-sans", className)} {...rest}>
      <span aria-hidden className="flex h-(--control-compact) items-center px-2 text-xs text-muted-foreground @max-[100px]/rail:hidden">{title}</span>
      <span aria-hidden className="mx-2 mb-2 hidden h-px bg-border @max-[100px]/rail:block" />
      {items.map((thread) => (
        <button
          key={thread.id} type="button" title={thread.title} aria-current={thread.id === value ? "page" : undefined} onClick={() => onValueChange(thread.id)}
          className={cn("flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/60 focus-visible:-outline-offset-2 @max-[100px]/rail:h-(--control-compact) @max-[100px]/rail:items-center @max-[100px]/rail:justify-center @max-[100px]/rail:px-0", HIGHLIGHT_SURFACE.currentPage)}
        >
          <ThreadMark thread={thread} className="h-5 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col @max-[100px]/rail:sr-only">
            <Truncate className={cn("text-sm leading-5", thread.tone || thread.id === value ? "font-medium text-foreground" : "text-muted-foreground")}>{thread.title}</Truncate>
            <span className="flex min-w-0 gap-1 text-xs leading-4 text-muted-foreground">
              {thread.stateLabel ? <span className={cn("shrink-0", thread.tone && TONE_INK[thread.tone])}>{thread.stateLabel}</span> : null}
              {thread.stateLabel && thread.place ? <span aria-hidden>·</span> : null}
              {thread.place ? <Truncate>{thread.place}</Truncate> : null}
            </span>
          </span>
        </button>
      ))}
    </nav>
  );
}
