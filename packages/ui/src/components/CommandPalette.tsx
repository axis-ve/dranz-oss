"use client";

import type { ComponentProps } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { Command, defaultFilter } from "cmdk";
import { cn } from "../lib/cn.js";
import { useShortcutLabel } from "../lib/shortcut-keys.js";
import { useFocusReturn } from "../lib/focus-return.js";
import { CMDK_ROW, DIALOG_OVERLAY, DIALOG_SURFACE, SEARCH_INPUT } from "../lib/surfaces.js";
import { Sign, type SignName } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface CommandItemDef {
  id: string;
  /** Items with the same group stand together under its name. */
  group: string;
  label: string;
  /** A few words on the right: where it leads, or its own shortcut. */
  hint?: string;
  /** Other words to find it by. */
  keywords?: string;
  sign?: SignName;
  onSelect: () => void;
}

export interface CommandPaletteProps extends Omit<ComponentProps<typeof DialogPrimitive.Content>, "children" | "title"> {
  items: CommandItemDef[];
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Hold the search text yourself, for example to search on a server. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** Turn it off when `items` are already the results for `query`. */
  shouldFilter?: boolean;
  placeholder?: string;
  emptyMessage?: string;
}

/** Everything the app can do, one search away. Binding a key that opens it is up to your app. */
export function CommandPalette({
  items, open, defaultOpen = false, onOpenChange, query, onQueryChange, shouldFilter = true,
  placeholder = "Search", emptyMessage = "Nothing found.", "aria-label": label = "Commands",
  className, onOpenAutoFocus, onCloseAutoFocus, ...rest
}: CommandPaletteProps) {
  const [shown, setShown] = useControllableState({ prop: open, defaultProp: defaultOpen, onChange: onOpenChange });
  const focus = useFocusReturn({ open: shown, onOpenAutoFocus, onCloseAutoFocus });
  const shortcutLabel = useShortcutLabel();
  const groups = new Map<string, CommandItemDef[]>();
  for (const item of items) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);

  return (
    <DialogPrimitive.Root open={shown} onOpenChange={setShown}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={DIALOG_OVERLAY} />
        <DialogPrimitive.Content
          data-slot="dialog" aria-describedby={undefined}
          className={cn(DIALOG_SURFACE, "top-16 w-[min(560px,calc(100vw-32px))] sm:top-24", className)}
          {...focus} {...rest}
        >
          <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
          <Command
            label={label} shouldFilter={shouldFilter}
            // Match on the words, not on the id that tells two items of one name apart.
            filter={(_, search, keywords) => defaultFilter(keywords?.join(" ") ?? "", search)}
            className="flex flex-col"
          >
            <div className="flex h-10 items-center gap-3 border-b border-border px-3 text-muted-foreground">
              <Sign name="search" />
              <Command.Input data-zoom="off" className={cn(SEARCH_INPUT, "text-ellipsis")} placeholder={placeholder} value={query} onValueChange={onQueryChange} />
            </div>
            <Command.List className="max-h-[min(472px,calc(100dvh-176px))] overflow-y-auto pt-(--inset) pb-2">
              <Command.Empty className="px-3 pt-3 pb-1 text-sm text-muted-foreground">{emptyMessage}</Command.Empty>
              {[...groups].map(([group, members]) => (
                <Command.Group
                  key={group} heading={group}
                  className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground"
                >
                  {members.map((item) => (
                    <Command.Item
                      key={item.id} value={item.id} keywords={[group, item.label, item.hint ?? "", item.keywords ?? ""]}
                      className={cn(CMDK_ROW, "gap-3 px-[calc(16px-var(--inset,0px))] text-sm text-foreground")}
                      onSelect={() => { setShown(false); item.onSelect(); }}
                    >
                      {item.sign ? <Sign name={item.sign} /> : <span className="size-4 shrink-0" />}
                      <Truncate className="flex-1">{item.label}</Truncate>
                      {item.hint ? <Truncate className="max-w-1/2 shrink-0 text-xs text-muted-foreground">{shortcutLabel(item.hint)}</Truncate> : null}
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
