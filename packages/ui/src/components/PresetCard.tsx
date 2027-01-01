"use client";

import { Children, useRef, type ComponentProps, type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import type { LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { useFocusHeir } from "../lib/use-focus-heir.js";
import { Button } from "./Button.js";
import { CommandLine } from "./CommandLine.js";
import { LampStatus, type LampMode } from "./Lamp.js";
import { Truncate } from "./Text.js";

/** Cards in a row share one height. An open card takes the whole row, so it never stretches the others. */
export function PresetGrid({ className, ...rest }: ComponentProps<"div">) {
  return <div data-slot="preset-grid" className={cn("grid w-full min-w-0 grid-flow-row-dense grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3", className)} {...rest} />;
}

export interface PresetCardProps extends Omit<ComponentProps<"article">, "title"> {
  title: string;
  description: string;
  statusLabel?: string;
  statusTone?: LitTone;
  statusMode?: LampMode;
  /** One quiet line, such as where it comes from. */
  meta?: string;
  icon?: ReactNode;
  /** What it runs, with a copy button. */
  commandPreview?: string;
  tags?: string[];
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  expandLabel?: string;
  collapseLabel?: string;
  primaryLabel?: string;
  primaryDisabled?: boolean;
  primaryBusy?: boolean;
  onPrimaryAction?: () => void;
  onCancel?: () => void;
  footerActions?: ReactNode;
  disabled?: boolean;
  /** The form or details the card opens to. Without them the main button shows at once. */
  children?: ReactNode;
}

/** Something ready-made to add: a tool server, an extension, a workflow. It opens to its settings. */
export function PresetCard({
  title, description, statusLabel, statusTone, statusMode, meta, icon, commandPreview, tags,
  open, defaultOpen = false, onOpenChange, expandLabel = "Configure", collapseLabel = "Cancel",
  primaryLabel = "Apply", primaryDisabled = false, primaryBusy = false, onPrimaryAction, onCancel,
  footerActions, disabled = false, children, className, ...rest
}: PresetCardProps) {
  const [isExpanded, setExpanded] = useControllableState({ prop: open, defaultProp: defaultOpen, onChange: onOpenChange });
  // Children that render nothing do not make a body, so the card offers its action directly
  const hasExpandableBody = Children.toArray(children).length > 0;
  // The button that opens the card leaves as it opens, and the ones that close it leave with the form.
  const opener = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const leavesClosed = useFocusHeir(() => body.current?.querySelector<HTMLElement>(":is(input, textarea, select, button):enabled, a[href]"));
  const leavesOpen = useFocusHeir(() => opener.current);
  const primaryButton = onPrimaryAction ? (
    <Button variant="default" size="dense" disabled={disabled || primaryDisabled || primaryBusy} onClick={onPrimaryAction}>
      {primaryBusy ? "Saving…" : primaryLabel}
    </Button>
  ) : null;

  const article = (
    <article
      data-slot="preset-card"
      data-expanded={hasExpandableBody && isExpanded ? "" : undefined}
      className={cn("flex min-w-0 flex-col gap-3 p-3 data-[expanded]:col-span-full", CARD_SURFACE, className)}
      {...rest}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {icon ? <span className="inline-flex shrink-0 items-center text-foreground">{icon}</span> : null}
            <h3 className="m-0 min-w-0 text-sm font-medium text-foreground"><Truncate>{title}</Truncate></h3>
          </div>
          {statusLabel ? <LampStatus mode={statusMode ?? (statusTone ? "on" : "off")} tone={statusTone} className="h-5">{statusLabel}</LampStatus> : null}
        </div>
        <p className="m-0 text-sm text-muted-foreground">{description}</p>
      </div>

      {meta || commandPreview || (tags && tags.length > 0) ? (
        <div className="flex min-w-0 flex-col text-xs text-muted-foreground">
          {meta ? <Truncate>{meta}</Truncate> : null}
          {commandPreview ? <CommandLine command={commandPreview} wrap={isExpanded && hasExpandableBody} /> : null}
          {/* One line: a tag that does not fit is left out whole */}
          {tags && tags.length > 0 ? (
            <ul className="m-0 flex h-4 list-none flex-wrap overflow-hidden p-0">
              {tags.map((tag, i) => (
                <li key={tag} className="flex h-4 max-w-full">
                  {i > 0 ? <span className="mx-2" aria-hidden="true">·</span> : null}
                  <Truncate>{tag}</Truncate>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {hasExpandableBody ? (
        <Collapsible.Content ref={body} className="flex flex-col gap-4 border-t border-border pt-4">
          {/* Radix takes these two away first and the box around them later. */}
          <div ref={leavesOpen} className="flex flex-col gap-3">{children}</div>
          <div ref={leavesOpen} className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" size="dense" disabled={primaryBusy} onClick={() => { onCancel?.(); setExpanded(false); }}>{collapseLabel}</Button>
            {primaryButton}
          </div>
        </Collapsible.Content>
      ) : null}

      {!isExpanded && (hasExpandableBody || onPrimaryAction || footerActions) ? (
        <div ref={leavesClosed} className="flex min-h-8 flex-wrap items-center justify-end gap-2">
          {footerActions}
          {hasExpandableBody ? (
            <Collapsible.Trigger asChild><Button ref={opener} variant="outline" size="dense" disabled={disabled}>{expandLabel}</Button></Collapsible.Trigger>
          ) : primaryButton}
        </div>
      ) : null}
    </article>
  );

  return hasExpandableBody ? <Collapsible.Root open={isExpanded} onOpenChange={setExpanded} asChild>{article}</Collapsible.Root> : article;
}
