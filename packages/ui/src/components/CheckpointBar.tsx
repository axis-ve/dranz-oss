"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import type { LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { LampStatus, type LampMode } from "./Lamp.js";
import { SelectMenu } from "./SelectMenu.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface CheckpointItem {
  id: string;
  label: string;
  sublabel?: string;
  tone?: LitTone;
}

export interface CheckpointBarProps extends Omit<ComponentProps<"div">, "children" | "title"> {
  title?: string;
  branch?: string;
  statusLabel?: string;
  statusTone?: LitTone;
  statusMode?: LampMode;
  /** The saved points to go back to, newest first. */
  items: CheckpointItem[];
  /** The chosen one's id. Leave it out and the bar keeps the choice itself, from the first on. */
  value?: string;
  onValueChange?: (id: string) => void;
  /** Each button shows only when its callback is there. */
  onRevert?: (id: string) => void;
  diffOpen?: boolean;
  onDiffOpenChange?: (open: boolean) => void;
  onCommit?: () => void;
  /** There is work that is not committed yet. Makes Commit the main button. */
  hasChanges?: boolean;
  onPush?: () => void;
  onCreatePr?: () => void;
  /** Turns the actions off while one of them runs. */
  busy?: boolean;
  busyAction?: "revert" | "diff" | "commit" | "push" | "pr";
  disabled?: boolean;
  revertLabel?: string;
  diffLabel?: string;
  commitLabel?: string;
  pushLabel?: string;
  prLabel?: string;
  /** More buttons, at the end. In a narrow bar they stand beside the branch. */
  extraActions?: ReactNode;
}

/** Where the work stands, the points to go back to, and what to do with it: compare, commit, push. */
export function CheckpointBar({
  title, branch, statusLabel, statusTone, statusMode, items, value, onValueChange, onRevert,
  diffOpen = false, onDiffOpenChange, onCommit, hasChanges = false, onPush, onCreatePr,
  busy = false, busyAction, disabled = false, revertLabel = "Revert", diffLabel,
  commitLabel = "Commit", pushLabel = "Push", prLabel = "Create PR", extraActions, className, ...rest
}: CheckpointBarProps) {
  const [picked, setPicked] = useState<string>();
  const effectiveSelectedId = value ?? (items.find((item) => item.id === picked) ?? items[0])?.id ?? "";
  const hasCheckpoints = items.length > 0;
  const actionsDisabled = disabled || busy;
  const actions = [
    onRevert && hasCheckpoints && { key: "revert", label: busyAction === "revert" ? "Reverting…" : revertLabel, disabled: actionsDisabled || !effectiveSelectedId, onClick: () => onRevert(effectiveSelectedId) },
    onDiffOpenChange && { key: "diff", label: busyAction === "diff" ? "Loading…" : (diffLabel ?? (diffOpen ? "Hide diff" : "Diff")), pressed: diffOpen, disabled: disabled || busyAction === "diff", onClick: () => onDiffOpenChange(!diffOpen) },
    onCommit && { key: "commit", label: busyAction === "commit" ? "Committing…" : commitLabel, variant: hasChanges ? ("default" as const) : ("outline" as const), disabled: actionsDisabled, onClick: onCommit },
    onPush && { key: "push", label: busyAction === "push" ? "Pushing…" : pushLabel, disabled: actionsDisabled, onClick: onPush },
    onCreatePr && { key: "pr", label: busyAction === "pr" ? "Creating…" : prLabel, disabled: actionsDisabled, onClick: onCreatePr },
  ].filter((action): action is Exclude<typeof action, false | undefined> => Boolean(action));

  return (
    <div
      className={cn("@container/bar w-full min-w-0 p-3", CARD_SURFACE, className)}
      data-slot="checkpoint-bar" role="group" aria-label={title ?? "Checkpoints"} {...rest}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-3 @3xl/bar:flex-nowrap">
        <div className="flex h-(--control-compact) min-w-0 flex-1 items-center gap-3">
          {title ? <Truncate className="max-w-1/2 shrink-0 text-sm font-medium text-foreground">{title}</Truncate> : null}
          {/* One line: the status drops out before the branch is cut */}
          <div className="flex h-5 min-w-0 flex-wrap items-center gap-x-3 overflow-hidden">
            {branch ? <span className="flex h-5 max-w-full min-w-0 items-center gap-1 text-xs text-muted-foreground"><Sign name="branch" /><Truncate>{branch}</Truncate></span> : null}
            {statusLabel ? <LampStatus mode={statusMode ?? (statusTone ? "on" : "off")} tone={statusTone} className="h-5">{statusLabel}</LampStatus> : null}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2 @max-3xl/bar:order-last @max-3xl/bar:w-full @3xl/bar:shrink-0 @3xl/bar:flex-nowrap">
          {hasCheckpoints ? (
            <div className="min-w-0 flex-1 basis-60 @3xl/bar:w-48 @3xl/bar:flex-none">
              <SelectMenu
                aria-label="Checkpoint" size="dense" className="w-full" value={effectiveSelectedId}
                onValueChange={(id) => { setPicked(id); onValueChange?.(id); }} items={items.map(({ id, ...item }) => ({ value: id, ...item }))}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {actions.map((action) => (
              <Button key={action.key} variant={action.variant ?? "outline"} size="dense" aria-pressed={action.pressed} disabled={action.disabled} onClick={action.onClick}>
                {action.label}
              </Button>
            ))}
          </div>
        </div>

        {extraActions ? <div className="flex shrink-0 items-center gap-2">{extraActions}</div> : null}
      </div>
    </div>
  );
}
