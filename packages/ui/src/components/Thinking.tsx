"use client";

import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { stopwatch } from "../lib/agent-words.js";
import { cn } from "../lib/cn.js";
import { useKeptOpen } from "../lib/kept-open.js";
import { escapeRegExp } from "../lib/regexp.js";
import { SHIMMER } from "../lib/shimmer.js";
import { useNow } from "../lib/use-now.js";
import { Markdown } from "./Markdown.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

/** What the thought is about now: its last line that is only a heading in bold, the form in which Claude and OpenAI title their summaries. */
function thinkingAbout(text: string): string | undefined {
  const headings = text.match(/^\*\*[^*\n]{3,90}\*\*[ \t]*$/gm);
  return headings?.at(-1)?.trim().slice(2, -2).replace(/[.…:]+$/, "").trim() || undefined;
}

export interface ThinkingProps extends Omit<ComponentProps<"div">, "children"> {
  /** The model's own words, as Markdown, if it shares them. */
  text?: string;
  running?: boolean;
  /** How long a finished thought took, in milliseconds. */
  ms?: number;
  /** Keeps it open or closed while a `MessageList` scrolls. */
  name?: string;
  /** Open while it runs and closed after, unless you say otherwise. */
  defaultOpen?: boolean;
}

/** A model that thinks: what about, for how long, and its words as they come. Finished, it folds to one line that opens again. */
export function Thinking({ text = "", running = false, ms, name = "thinking", defaultOpen, className, ...rest }: ThinkingProps) {
  const [open, setOpen] = useKeptOpen(`thinking:${name}`, defaultOpen ?? running);
  const [since] = useState(() => Date.now());
  const waited = (useNow(1_000, running ? undefined : 0) ?? since) - since;
  const box = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  const about = thinkingAbout(text);
  // The line above says it already. A box with nothing else in it stays away.
  const words = running && about ? text.replace(new RegExp(`^\\*\\*${escapeRegExp(about)}[.…:]*\\*\\*[ \\t]*$(?![\\s\\S]*^\\*\\*[^*\\n]{3,90}\\*\\*[ \\t]*$)`, "m"), "") : text;
  // The newest line stays in view, unless the reader scrolled up to look back.
  useLayoutEffect(() => {
    const node = box.current;
    if (running && node && follows.current) node.scrollTop = node.scrollHeight;
  }, [text, running, open]);

  const title = running ? (about ?? "Thinking") : `Thought${ms === undefined ? "" : ` for ${Math.max(1, Math.round(ms / 1_000))} s`}`;
  const head = (
    <>
      <span className={cn("min-w-0 truncate", running && SHIMMER)}>{title}</span>
      {/* Some models think for a minute before their first word. The clock says that it is not stuck. */}
      {running && waited >= 3_000 ? <span className="shrink-0 text-xs tabular-nums">{stopwatch(waited)}</span> : null}
      {!running && about ? <Truncate className="text-xs">{about}</Truncate> : null}
    </>
  );
  const row = "flex h-8 w-full min-w-0 items-center gap-2 text-left text-sm text-muted-foreground";
  if (!words.trim()) return <div data-slot="thinking" data-running={running || undefined} className={cn(row, className)} {...rest}>{head}</div>;
  return (
    <Collapsible.Root data-slot="thinking" data-running={running || undefined} open={open} onOpenChange={setOpen} className={cn("w-full min-w-0", className)} {...rest}>
      <Collapsible.Trigger className={cn(row, "group cursor-pointer transition-colors hover:text-foreground")}>
        {head}
        <Sign name="open-row" className="group-data-[state=open]:rotate-90" />
      </Collapsible.Trigger>
      <Collapsible.Content className="pb-2">
        <div
          ref={box} tabIndex={0} role="group" aria-label="What the model thinks"
          className={cn("overflow-y-auto overscroll-contain rounded-md bg-muted/40 px-3 py-2", running ? "max-h-48" : "max-h-96")}
          onScroll={({ currentTarget: node }) => { follows.current = node.scrollHeight - node.scrollTop - node.clientHeight < 8; }}
        >
          <Markdown content={words} className="max-w-[68ch] text-muted-foreground [&_strong]:text-foreground" />
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
