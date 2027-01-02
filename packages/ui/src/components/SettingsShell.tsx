"use client";

import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import * as Tabs from "@radix-ui/react-tabs";
import { cn } from "../lib/cn.js";
import { CARD_SURFACE, ROW_STRETCH_BUTTON } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { Input } from "./Input.js";
import { Truncate } from "./Text.js";

export interface SettingsCategory {
  id: string;
  label: string;
  icon?: ReactNode;
  /** A number or one short word after the name. */
  count?: number | string;
}

export interface SettingsShellProps extends Omit<ComponentProps<"div">, "defaultValue"> {
  items: SettingsCategory[];
  /** The open category's id. Give "" while search results stand in for a category. */
  value: string;
  onValueChange: (id: string) => void;
  /** "tabs" suits an app that already has a side menu. "rail" puts the categories at the side. */
  layout?: "tabs" | "rail";
  /** With `onQueryChange`, shows a search field. */
  query?: string;
  onQueryChange?: (query: string) => void;
  searchPlaceholder?: string;
  header?: ReactNode;
  footer?: ReactNode;
}

const TAB =
  "inline-flex h-(--control-compact) max-w-full shrink-0 cursor-pointer items-center gap-2 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:-outline-offset-2 data-[state=active]:text-foreground";
const LAYOUT = {
  tabs: "relative px-2 after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 data-[state=active]:after:bg-foreground forced-colors:data-[state=active]:after:bg-[CanvasText]",
  rail: "rounded-md justify-between px-3 text-left hover:bg-muted/60 data-[state=active]:bg-muted @2xl/settings:w-full",
};

/** Settings in categories, with an optional search. You draw the open category as its children. It follows the width of its own place, not of the window. */
export function SettingsShell({
  items, value, onValueChange, layout = "tabs", query = "", onQueryChange,
  searchPlaceholder = "Search settings", "aria-label": label = "Settings", header, footer, children, className, dir: _dir, ...rest
}: SettingsShellProps) {
  const rail = layout === "rail";
  const tabs = useRef<HTMLDivElement>(null);
  // In a narrow pane the row scrolls sideways, so the open tab may start outside it.
  useEffect(() => {
    const row = tabs.current;
    const open = row?.querySelector<HTMLElement>("[data-state=active]");
    if (row && open && row.scrollWidth > row.clientWidth) row.scrollLeft = open.offsetLeft - (row.clientWidth - open.offsetWidth) / 2;
  }, [value]);

  const search = onQueryChange ? (
    <Input
      type="search" value={query} onChange={(event) => onQueryChange(event.target.value)}
      placeholder={searchPlaceholder} aria-label={searchPlaceholder} className={cn("h-(--control-compact) px-2", !rail && "@xl/settings:w-60")}
    />
  ) : null;

  const list = (
    <Tabs.List
      ref={tabs}
      aria-label={label}
      // Each tab carries its own side padding, so the focus line clears the words and the rule keeps the page edge.
      className={cn("flex min-w-0 flex-wrap", rail ? "gap-1 @2xl/settings:flex-col @2xl/settings:flex-nowrap" : "relative -mx-2 -mb-px gap-x-2 gap-y-1 @max-2xl/settings:flex-nowrap @max-2xl/settings:overflow-x-auto @max-2xl/settings:[scrollbar-width:none]")}
    >
      {items.map((item) => (
        <Tabs.Trigger key={item.id} value={item.id} className={cn(TAB, LAYOUT[layout])}>
          <span className="inline-flex min-w-0 items-center gap-2">
            {item.icon ? <span className="shrink-0">{item.icon}</span> : null}
            <span className="truncate">{item.label}</span>
          </span>
          {item.count === undefined ? null : <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">{item.count}</span>}
        </Tabs.Trigger>
      ))}
    </Tabs.List>
  );

  const panel = "flex min-w-0 flex-col gap-8 focus-visible:outline-offset-4";
  const body = items.some((item) => item.id === value) ? <Tabs.Content value={value} className={panel}>{children}</Tabs.Content> : <div className={panel}>{children}</div>;

  return (
    <Tabs.Root
      data-slot="settings-shell" value={value} onValueChange={onValueChange} orientation={rail ? "vertical" : "horizontal"}
      className={cn("@container/settings w-full min-w-0", !rail && "flex flex-col gap-6", className)}
      {...rest}
    >
      {rail ? (
        <div className="grid grid-cols-1 items-start gap-6 @2xl/settings:grid-cols-[192px_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-3 @2xl/settings:sticky @2xl/settings:top-4">
            {search}{list}
            {footer ? <div className="hidden pt-2 text-xs text-muted-foreground @2xl/settings:block">{footer}</div> : null}
          </div>
          <div className="flex min-w-0 flex-col gap-8">{header}{body}</div>
        </div>
      ) : (
        <>
          {header || search ? (
            <div className="flex flex-col gap-3 @xl/settings:flex-row @xl/settings:items-start @xl/settings:justify-between">
              <div className="min-w-0 flex-1">{header}</div>{search}
            </div>
          ) : null}
          <div className="min-w-0 border-b border-border">{list}</div>
          {body}
          {footer ? <div className="text-xs text-muted-foreground">{footer}</div> : null}
        </>
      )}
    </Tabs.Root>
  );
}

export interface SettingsGroupProps extends Omit<ComponentProps<"section">, "title"> {
  title: string;
  description?: ReactNode;
  /** A button for the whole group, on the right of its heading. */
  action?: ReactNode;
}

/** A heading and one panel of rows under it. Do not put another panel inside. */
export function SettingsGroup({ title, description, action, children, className, ...rest }: SettingsGroupProps) {
  return (
    <section data-slot="settings-group" className={cn("flex min-w-0 flex-col gap-3", className)} {...rest}>
      <div className="flex min-w-0 items-end justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="m-0 text-sm font-medium text-foreground"><Truncate>{title}</Truncate></h3>
          {description ? <p className="m-0 text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className={cn("min-w-0 divide-y divide-border", CARD_SURFACE)}>{children}</div>
    </section>
  );
}

export interface SettingsRowProps extends Omit<ComponentProps<"div">, "title"> {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  /** The id of the control, so that a press on the title reaches it. */
  htmlFor?: string;
  /** The control, or the buttons for this row. */
  control?: ReactNode;
  /** Buttons for the whole row. They stand beside the status, and in a narrow pane under everything else, where they share the width. */
  actions?: ReactNode;
  /** How it is doing: a `Lamp` or a `Badge`. */
  status?: ReactNode;
  /** Everything else about it, with the buttons to change it. Stays folded until the row is opened, and stands under the name. */
  details?: ReactNode;
  /** Opens and closes the details from outside. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shows the whole title over as many lines as it takes, for a sentence someone wrote. */
  wrap?: boolean;
  /** Always shown under the row, for example a form that belongs to it. */
  children?: ReactNode;
}

/** One setting, or one thing in a list: its name, what it is, and what you can do with it. */
export function SettingsRow({ title, description, icon, htmlFor, control, actions, status, details, open, onOpenChange, wrap = false, children, className, ...rest }: SettingsRowProps) {
  const name = wrap ? <span className="font-normal wrap-anywhere">{title}</span> : <Truncate>{title}</Truncate>;
  return (
    <Collapsible.Root asChild open={open} onOpenChange={onOpenChange}>
      <div data-slot="settings-row" className={cn("@container/row flex min-h-12 w-full min-w-0 flex-col justify-center gap-3 px-3 py-2", details && "relative transition-colors hover:bg-foreground/3", className)} {...rest}>
        {/* A switch stays beside its name at any width. Only a control too wide for that drops below. */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 flex-[1_1_9rem] items-start gap-2">
            {/* As tall as the title, so the icon stands beside the name and not between two lines. */}
            {icon ? <span className="inline-flex h-5 shrink-0 items-center">{icon}</span> : null}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm font-medium text-foreground">
              {htmlFor ? <label htmlFor={htmlFor}>{name}</label> : name}
              {description ? <div className="min-w-0 text-xs font-normal text-muted-foreground">{description}</div> : null}
            </div>
          </div>
          {control || actions || status || details ? (
            // In a narrow pane the status stays beside the name, in one column with the rows around it, and a wide control goes below.
            <div className="contents @md/row:ml-auto @md/row:flex @md/row:max-w-full @md/row:shrink-0 @md/row:items-center @md/row:gap-2">
              {/* The whole row opens the details, so what has a job of its own stands above that. */}
              {control ? <div className={cn("ml-auto flex max-w-full flex-wrap items-center justify-end gap-2 @max-md/row:order-1", details && "relative z-1")}>{control}</div> : null}
              {actions ? <div className={cn("flex items-center gap-2 @max-md/row:hidden", details && "relative z-1")}>{actions}</div> : null}
              {status || details ? <div className="flex shrink-0 items-center gap-2">
              {status}
              {details ? (
                <Collapsible.Trigger asChild>
                  <Button variant="ghost" size="dense" iconOnly sign="open-menu" aria-label={`Details of ${title}`} flush="end" className={cn(ROW_STRETCH_BUTTON, "hover:bg-transparent data-[state=open]:*:rotate-180")} />
                </Collapsible.Trigger>
              ) : null}
              </div> : null}
            </div>
          ) : null}
        </div>
        {details ? <Collapsible.Content className={cn("relative z-1 min-w-0 text-xs text-muted-foreground", icon && "@md/row:pl-6")}>{details}</Collapsible.Content> : null}
        {children}
        {actions ? <div className="mb-1 grid auto-cols-fr grid-flow-col gap-2 @md/row:hidden">{actions}</div> : null}
      </div>
    </Collapsible.Root>
  );
}
