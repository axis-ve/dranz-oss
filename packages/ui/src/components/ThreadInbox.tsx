"use client";

import { useState, type ComponentProps } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { cn } from "../lib/cn.js";
import { MENU_ROW, POPOVER_SURFACE, ROW_STRETCH_BUTTON, TONE_INK } from "../lib/surfaces.js";
import { canSettle, needsAttention, partitionInbox, type ThreadListItem } from "../lib/threads.js";
import { Button } from "./Button.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";
import { ThreadMark } from "./ThreadRail.js";

export interface ThreadInboxProps extends Omit<ComponentProps<"nav">, "children"> {
  /** All threads with their live state and optional `pinned` / `settled` flags. `useThreadInbox` builds this for you. */
  items: ThreadListItem[];
  /** The open thread's id. */
  value?: string | null;
  onValueChange: (id: string) => void;
  /** Heading for the active inbox. Defaults to "Inbox". */
  title?: string;
  /** Heading for the collapsed settled shelf. Defaults to "Settled". */
  settledTitle?: string;
  /** Quiet line shown when the inbox is clear. Pass `null` to hide it. */
  empty?: string | null;
  /** Settles one thread out of the inbox into the collapsed Settled shelf. */
  onSettle?: (id: string) => void;
  /** Moves a settled thread back into the active inbox. */
  onReopen?: (id: string) => void;
  /** Pins or unpins a thread in the active inbox. */
  onTogglePin?: (id: string, pinned: boolean) => void;
  /** Marks an idle or settled thread unread so it returns to the top of the inbox. */
  onMarkUnread?: (id: string) => void;
  /** Bulk-settles idle and done unpinned threads in one press. Receives their ids. */
  onSettleAll?: (ids: string[]) => void;
  /** Controls whether the Settled shelf is open. */
  settledOpen?: boolean;
  defaultSettledOpen?: boolean;
  onSettledOpenChange?: (open: boolean) => void;
}

interface InboxRowProps {
  thread: ThreadListItem;
  current: boolean;
  settled: boolean;
  onOpen: (id: string) => void;
  onSettle?: (id: string) => void;
  onReopen?: (id: string) => void;
  onTogglePin?: (id: string, pinned: boolean) => void;
  onMarkUnread?: (id: string) => void;
}

function InboxRow({ thread, current, settled, onOpen, onSettle, onReopen, onTogglePin, onMarkUnread }: InboxRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const settleable = !settled && Boolean(onSettle) && canSettle(thread);
  const reopenable = settled && Boolean(onReopen);
  const canUnread = Boolean(onMarkUnread) && !needsAttention(thread);
  const hasMenu = Boolean(onTogglePin || settleable || reopenable || canUnread);
  const hasQuick = settleable || reopenable;
  const hasActions = hasQuick || hasMenu;

  return (
    <div
      data-slot="thread-inbox-row"
      data-settled={settled || undefined}
      data-pinned={thread.pinned || undefined}
      data-menu-open={menuOpen || undefined}
      className={cn(
        "group/row relative flex w-full min-w-0 items-center rounded-md transition-colors hover:bg-muted/60",
        current && "bg-muted forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none",
        "@max-[100px]/rail:h-(--control-compact) @max-[100px]/rail:justify-center",
      )}
    >
      <button
        type="button"
        title={thread.title}
        aria-current={current ? "page" : undefined}
        onClick={() => onOpen(thread.id)}
        className={cn(
          ROW_STRETCH_BUTTON,
          "flex min-w-0 flex-1 items-start gap-3 rounded-md px-2 py-1 @max-[100px]/rail:h-(--control-compact) @max-[100px]/rail:items-center @max-[100px]/rail:justify-center @max-[100px]/rail:px-0",
        )}
      >
        <ThreadMark thread={thread} className={cn("h-5", settled && !current ? "text-muted-foreground/70" : "text-muted-foreground")} />
        <span className="flex min-w-0 flex-1 flex-col @max-[100px]/rail:sr-only">
          <span className="flex min-w-0 items-center gap-1">
            <Truncate
              className={cn(
                "min-w-0 flex-1 text-sm leading-5",
                settled && !current
                  ? "text-muted-foreground"
                  : thread.tone || current
                    ? "font-medium text-foreground"
                    : "text-muted-foreground",
              )}
            >
              {thread.title}
            </Truncate>
            {thread.pinned ? <Sign name="pin" className="shrink-0 text-muted-foreground" /> : null}
          </span>
          <span className="flex min-w-0 gap-1 text-xs leading-4 text-muted-foreground">
            {thread.stateLabel ? <span className={cn("shrink-0", thread.tone && TONE_INK[thread.tone])}>{thread.stateLabel}</span> : null}
            {thread.stateLabel && thread.place ? <span aria-hidden>·</span> : null}
            {thread.place ? <Truncate>{thread.place}</Truncate> : null}
          </span>
        </span>
      </button>

      {hasActions ? (
        <div
          className={cn(
            "relative z-10 flex w-0 shrink-0 items-center overflow-hidden opacity-0 @max-[100px]/rail:hidden",
            "group-hover/row:w-auto group-hover/row:overflow-visible group-hover/row:pr-1 group-hover/row:opacity-100",
            "group-focus-within/row:w-auto group-focus-within/row:overflow-visible group-focus-within/row:pr-1 group-focus-within/row:opacity-100",
            "pointer-coarse:w-auto pointer-coarse:overflow-visible pointer-coarse:pr-1 pointer-coarse:opacity-100",
            menuOpen && "w-auto overflow-visible pr-1 opacity-100",
          )}
        >
          {settleable ? (
            <Button
              variant="ghost"
              size="dense"
              iconOnly
              sign="tick"
              aria-label={`Settle ${thread.title}`}
              title="Settle"
              onClick={() => onSettle?.(thread.id)}
            />
          ) : reopenable ? (
            <Button
              variant="ghost"
              size="dense"
              iconOnly
              sign="undo"
              aria-label={`Move ${thread.title} to inbox`}
              title="Move to inbox"
              onClick={() => onReopen?.(thread.id)}
            />
          ) : null}

          {hasMenu ? (
            <Menu.Root open={menuOpen} onOpenChange={setMenuOpen}>
              <Menu.Trigger asChild>
                <Button
                  variant="ghost"
                  size="dense"
                  iconOnly
                  sign="more"
                  aria-label={`More for ${thread.title}`}
                  title="More"
                />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content align="end" sideOffset={4} collisionPadding={12} className={cn(POPOVER_SURFACE, "z-130 min-w-40 py-1")}>
                  {settleable ? (
                    <Menu.Item className={MENU_ROW} onSelect={() => onSettle?.(thread.id)}>
                      <Sign name="tick" />Settle
                    </Menu.Item>
                  ) : null}
                  {reopenable ? (
                    <Menu.Item className={MENU_ROW} onSelect={() => onReopen?.(thread.id)}>
                      <Sign name="undo" />Move to inbox
                    </Menu.Item>
                  ) : null}
                  {onTogglePin ? (
                    <Menu.Item className={MENU_ROW} onSelect={() => onTogglePin(thread.id, !thread.pinned)}>
                      <Sign name="pin" />{thread.pinned ? "Unpin" : "Pin"}
                    </Menu.Item>
                  ) : null}
                  {canUnread ? (
                    <Menu.Item className={MENU_ROW} onSelect={() => onMarkUnread?.(thread.id)}>
                      <Sign name="notices" />Mark unread
                    </Menu.Item>
                  ) : null}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Inbox-style thread sidebar: keeps only what needs you, is running, is pinned or is still active up front,
 * and tucks settled conversations into a collapsed shelf at the bottom. In a folded `AppShellRail`, only active marks stay.
 */
export function ThreadInbox({
  items,
  value,
  onValueChange,
  title = "Inbox",
  settledTitle = "Settled",
  empty = "Nothing needs you.",
  onSettle,
  onReopen,
  onTogglePin,
  onMarkUnread,
  onSettleAll,
  settledOpen,
  defaultSettledOpen = false,
  onSettledOpenChange,
  className,
  ...rest
}: ThreadInboxProps) {
  const [shelfOpen, setShelfOpen] = useControllableState({
    prop: settledOpen,
    defaultProp: defaultSettledOpen,
    onChange: onSettledOpenChange,
  });
  const { inbox, settled, clearableIds } = partitionInbox(items);
  const canBulkClear = Boolean(onSettleAll) && clearableIds.length > 0;

  if (items.length === 0 && !empty) return null;

  return (
    <nav data-slot="thread-inbox" aria-label={title} className={cn("flex min-w-0 flex-col gap-0.5 font-sans", className)} {...rest}>
      <div className="flex h-(--control-compact) items-center gap-1 px-2 @max-[100px]/rail:hidden">
        <span aria-hidden className="text-xs text-muted-foreground">{title}</span>
        {inbox.length > 0 ? (
          <span className="text-xs text-muted-foreground tabular-nums">{inbox.length}</span>
        ) : null}
        {canBulkClear ? (
          <Button
            variant="ghost"
            size="dense"
            flush="end"
            className="ml-auto text-xs text-muted-foreground hover:text-foreground"
            aria-label={`Clear ${clearableIds.length} idle ${clearableIds.length === 1 ? "thread" : "threads"}`}
            onClick={() => onSettleAll?.(clearableIds)}
          >
            Clear
          </Button>
        ) : null}
      </div>

      {inbox.length > 0 ? (
        <>
          <span aria-hidden className="mx-2 mb-2 hidden h-px bg-border @max-[100px]/rail:block" />
          {inbox.map((thread) => (
            <InboxRow
              key={thread.id}
              thread={thread}
              current={thread.id === value}
              settled={false}
              onOpen={onValueChange}
              onSettle={onSettle}
              onTogglePin={onTogglePin}
              onMarkUnread={onMarkUnread}
            />
          ))}
        </>
      ) : empty ? (
        <p data-slot="thread-inbox-empty" className="m-0 px-2 py-1 text-xs text-muted-foreground @max-[100px]/rail:hidden">
          {empty}
        </p>
      ) : null}

      {settled.length > 0 ? (
        <Collapsible.Root
          data-slot="thread-inbox-settled"
          open={shelfOpen}
          onOpenChange={setShelfOpen}
          className="mt-2 flex min-w-0 flex-col gap-0.5 @max-[100px]/rail:hidden"
        >
          <Collapsible.Trigger
            type="button"
            className="group/settled flex h-(--control-compact) w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:-outline-offset-2"
          >
            <Sign name="open-row" className="transition-transform duration-120 group-data-[state=open]/settled:rotate-90" />
            <span className="truncate">{settledTitle}</span>
            <span className="ml-auto shrink-0 tabular-nums">{settled.length}</span>
          </Collapsible.Trigger>
          <Collapsible.Content className="flex min-w-0 flex-col gap-0.5">
            {settled.map((thread) => (
              <InboxRow
                key={thread.id}
                thread={thread}
                current={thread.id === value}
                settled
                onOpen={onValueChange}
                onReopen={onReopen}
                onTogglePin={onTogglePin}
                onMarkUnread={onMarkUnread}
              />
            ))}
          </Collapsible.Content>
        </Collapsible.Root>
      ) : null}
    </nav>
  );
}
