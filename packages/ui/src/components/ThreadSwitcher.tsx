"use client";

import { useMemo, useState, type ComponentProps, type KeyboardEvent } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { Command, defaultFilter } from "cmdk";
import { cn } from "../lib/cn.js";
import { useShortcutLabel } from "../lib/shortcut-keys.js";
import { CMDK_ROW, HIGHLIGHT_SURFACE, MENU_ROW, POPOVER_SURFACE, SEARCH_INPUT, TONE_INK } from "../lib/surfaces.js";
import { pressingTone, type ThreadListItem } from "../lib/threads.js";
import { useAsyncAction } from "../lib/use-async-action.js";
import { Button } from "./Button.js";
import { ConfirmDialog, Dialog } from "./Dialog.js";
import { Field, FormActions, FormError } from "./Field.js";
import { Input } from "./Input.js";
import { Lamp } from "./Lamp.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";
import { ThreadMark } from "./ThreadRail.js";

export type { ThreadListItem } from "../lib/threads.js";

export interface ThreadSwitcherProps extends Omit<ComponentProps<"button">, "children" | "value" | "type"> {
  items: ThreadListItem[];
  /** The open thread's id. */
  value: string | null;
  onValueChange: (id: string) => void;
  /** Shows "New thread" at the top of the list. */
  onNewThread?: () => void;
  /** The keys your app gives to `onNewThread`, to show beside it. The menu does not listen for them. */
  newThreadKeys?: string;
  /** Adds "Rename" to a menu beside each thread. Return a promise and the dialog waits for it. */
  onRename?: (id: string, title: string) => unknown;
  /** Adds "Delete" to that menu. Asks first. */
  onDelete?: (id: string) => unknown;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const PRESSING_WORDS = { wait: "Another one needs you", stop: "Another one failed", ok: "Another one is done" };
const ROW = `${CMDK_ROW} text-left`;
/** On a button or a menu inside the list, these keys belong to it and not to the list. */
const keepKeys = (event: KeyboardEvent) => { if (event.key !== "Tab" && event.key !== "Escape") event.stopPropagation(); };
/** A row whose menu stands beside it is one shape with it. */
const JOINED = "mr-0 rounded-r-none";

function RenameDialog({ thread, onRename, onClose }: { thread: ThreadListItem; onRename: (id: string, title: string) => unknown; onClose: () => void }) {
  const [title, setTitle] = useState(thread.title);
  const { busy, error, run } = useAsyncAction();
  const name = title.trim();
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()} title="Rename thread" maxWidth={440}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name) return;
          void run(async () => { if (name !== thread.title) await onRename(thread.id, name); onClose(); });
        }}
      >
        <Field label="Title">
          <Input value={title} onChange={(event) => setTitle(event.target.value)} onFocus={(event) => event.target.select()} />
        </Field>
        {error ? <FormError>{error}</FormError> : null}
        <FormActions>
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !name}>Rename</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** The open conversation's title. Press it to find another one or start a new one. */
export function ThreadSwitcher({
  items, value, onValueChange, onNewThread, newThreadKeys, onRename, onDelete, open, defaultOpen = false, onOpenChange, className, ...rest
}: ThreadSwitcherProps) {
  const [shown, setShown] = useControllableState({ prop: open, defaultProp: defaultOpen, onChange: onOpenChange });
  const active = items.find((thread) => thread.id === value);
  const title = active?.title ?? "Threads";
  /** Something in another thread. The button says so, for a screen too narrow to list them. */
  const pressing = pressingTone(items, value);
  const shortcutLabel = useShortcutLabel();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState("");
  const [asking, setAsking] = useState<{ act: "rename" | "delete"; thread: ThreadListItem } | null>(null);
  // Found here and not by cmdk, so each thread's menu can stand in line with it, outside the listbox.
  const found = useMemo(() => {
    if (!query.trim()) return items;
    const scored = items.map((thread) => ({ thread, score: defaultFilter(`${thread.title} ${thread.place ?? ""} ${thread.stateLabel ?? ""}`, query) }));
    return scored.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).map(({ thread }) => thread);
  }, [items, query]);
  const change = (next: boolean) => { setShown(next); if (!next) setQuery(""); };
  const joined = onRename || onDelete ? JOINED : undefined;
  const menuActions = [
    ...(onRename ? [{ act: "rename" as const, sign: "edit" as const, label: "Rename" }] : []),
    ...(onDelete ? [{ act: "delete" as const, sign: "remove" as const, label: "Delete" }] : []),
  ];

  return (
    <>
      <Popover.Root open={shown} onOpenChange={change}>
        <Popover.Trigger
          data-slot="thread-switcher" title="Switch thread" aria-label={`Switch thread: ${title}${pressing ? `. ${PRESSING_WORDS[pressing]}` : ""}`}
          className={cn("inline-flex h-(--control-compact) max-w-[min(22.5rem,100%)] min-w-0 cursor-pointer rounded-md items-center gap-2 bg-transparent px-2 font-sans text-sm font-medium whitespace-nowrap text-foreground transition-colors hover:bg-foreground/5 data-[state=open]:bg-foreground/10", className)}
          {...rest}
        >
          {active ? <ThreadMark thread={active} /> : null}
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="truncate">{title}</span>
            <Sign name="open-menu" className="-mr-0.5 text-muted-foreground" />
          </span>
          {pressing ? <Lamp mode="on" tone={pressing} /> : null}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content aria-label="Threads" align="start" sideOffset={8} collisionPadding={12} className={cn(POPOVER_SURFACE, "w-112 max-w-[calc(100vw-24px)] overflow-hidden")}>
            <Command label="Find a thread" shouldFilter={false} value={highlight} onValueChange={setHighlight}>
              <label className="flex h-8 items-center gap-2 border-b border-border px-3 text-muted-foreground transition-colors focus-within:border-b-ring/60 focus-within:text-foreground">
                <Sign name="search" />
                <Command.Input data-zoom="off" value={query} onValueChange={setQuery} placeholder="Find a thread…" className={SEARCH_INPUT} />
              </label>
              <div className="flex max-h-80 items-start overflow-y-auto">
                <Command.List className="min-w-0 flex-1 py-(--inset)">
                  {onNewThread ? (
                    <Command.Item value="new" className={cn(ROW, joined, "font-medium")} onSelect={() => { change(false); onNewThread(); }}>
                      <Sign name="plus" />
                      <span className="flex-1">New thread</span>
                      {newThreadKeys ? <kbd className="font-sans text-xs font-normal text-muted-foreground">{shortcutLabel(newThreadKeys)}</kbd> : null}
                    </Command.Item>
                  ) : null}
                  {found.map((thread) => (
                    <Command.Item
                      key={thread.id} value={`thread:${thread.id}`} aria-current={thread.id === value || undefined}
                      className={cn(ROW, joined)} onSelect={() => { change(false); onValueChange(thread.id); }}
                    >
                      <ThreadMark thread={thread} />
                      <Truncate className={cn("flex-1", thread.id === value && "font-medium")}>{thread.title}</Truncate>
                      <span className="flex max-w-1/2 min-w-0 shrink-0 gap-1 text-xs text-muted-foreground">
                        {thread.place ? <Truncate>{thread.place}</Truncate> : null}
                        {thread.place && thread.stateLabel ? <span aria-hidden>·</span> : null}
                        {thread.stateLabel ? <span className={cn("shrink-0", thread.tone && TONE_INK[thread.tone])}>{thread.stateLabel}</span> : null}
                      </span>
                      <span className="flex size-4 shrink-0">{thread.id === value ? <Sign name="tick" /> : null}</span>
                    </Command.Item>
                  ))}
                  {found.length === 0 ? <p className="m-0 px-3 py-2 text-muted-foreground">No matching threads.</p> : null}
                </Command.List>
                {menuActions.length > 0 ? (
                  <div className="flex shrink-0 flex-col py-(--inset) pr-(--inset) [--more:calc(32px-var(--inset,0px))]">
                    {onNewThread ? <span className={cn("h-8 w-(--more) rounded-r-sm pointer-coarse:h-10 pointer-coarse:w-10", highlight === "new" && HIGHLIGHT_SURFACE.always)} /> : null}
                    {found.map((thread) => {
                      const key = `thread:${thread.id}`;
                      return (
                        <Menu.Root key={thread.id}>
                          <Menu.Trigger asChild>
                            <Button
                              variant="ghost" iconOnly sign="more" aria-label={`More for ${thread.title}`}
                              // Tab goes from the search to the menu of the thread that is marked.
                              tabIndex={highlight === key ? 0 : -1}
                              className={cn("h-8 w-(--more) justify-start rounded-none rounded-r-sm pl-2 pointer-coarse:size-10 pointer-coarse:justify-center pointer-coarse:pl-0 focus-visible:-outline-offset-2", highlight === key && HIGHLIGHT_SURFACE.always)}
                              onPointerEnter={() => setHighlight(key)} onKeyDown={keepKeys}
                            />
                          </Menu.Trigger>
                          <Menu.Portal>
                            <Menu.Content align="end" collisionPadding={12} onKeyDown={keepKeys} className={cn(POPOVER_SURFACE, "z-130 min-w-40 py-1")}>
                              {menuActions.map(({ act, sign, label }) => (
                                <Menu.Item key={act} className={MENU_ROW} onSelect={() => { change(false); setAsking({ act, thread }); }}>
                                  <Sign name={sign} />{label}
                                </Menu.Item>
                              ))}
                            </Menu.Content>
                          </Menu.Portal>
                        </Menu.Root>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </Command>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {asking?.act === "rename" && onRename ? <RenameDialog thread={asking.thread} onRename={onRename} onClose={() => setAsking(null)} /> : null}
      {asking?.act === "delete" && onDelete ? (
        <ConfirmDialog
          open onOpenChange={(open) => !open && setAsking(null)} title="Delete this thread?"
          description={asking.thread.title} confirmLabel="Delete thread" destructive onConfirm={() => onDelete(asking.thread.id)}
        />
      ) : null}
    </>
  );
}
