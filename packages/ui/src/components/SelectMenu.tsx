"use client";

import { Fragment, type ComponentProps, type ReactNode } from "react";
import * as Select from "@radix-ui/react-select";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { cva, type VariantProps } from "class-variance-authority";
import type { LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";
import { useFieldControl } from "../lib/field-context.js";
import { FIELD_FOCUS, HIGHLIGHT_SURFACE, OPTION_ROW_GROW, POPOVER_SURFACE, TONE_INK } from "../lib/surfaces.js";
import { Lamp } from "./Lamp.js";
import { Sign } from "./Sign.js";
import { Truncate } from "./Text.js";

export interface SelectMenuOption<T extends string = string> {
  /** "" is allowed, for "no choice". */
  value: T;
  label: string;
  /** A second line in the menu. */
  sublabel?: string;
  tone?: LitTone;
  icon?: ReactNode;
  disabled?: boolean;
  /** Starts a new group: a line above it sets it apart, for an action after a list of choices. */
  divider?: boolean;
}

const triggerVariants = cva(
  "inline-flex w-fit max-w-full rounded-md min-w-0 cursor-pointer items-center justify-between font-sans text-sm whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 data-[state=open]:bg-foreground/10 data-[state=open]:text-foreground",
  {
    variants: {
      variant: {
        default: `gap-2 border border-border bg-card pr-2 pl-3 text-foreground hover:border-input aria-invalid:border-destructive data-[state=open]:border-input ${FIELD_FOCUS}`,
        ghost: "gap-1 bg-transparent px-2 text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
      },
      size: { default: "h-(--control-compact)", lg: "h-(--control)", dense: "h-(--control-compact)" },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface SelectMenuProps<T extends string = string>
  extends Omit<ComponentProps<"button">, "children" | "value" | "defaultValue" | "onChange" | "type" | "prefix" | "dir">,
    VariantProps<typeof triggerVariants> {
  items: ReadonlyArray<SelectMenuOption<T>>;
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shows while nothing is chosen. */
  placeholder?: string;
  /** Words before the choice: "Sort: Newest". */
  prefix?: string;
  /** Marks the control when the chosen item has no icon of its own. */
  icon?: ReactNode;
  /** For a ghost menu at the end of a row: its words end where the row's text ends. */
  flush?: boolean;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  /** Takes part in a form under this name. */
  name?: string;
  required?: boolean;
}

// Radix keeps "" for "nothing chosen", but "no choice" is a fair item in a list.
const EMPTY = "\u0000empty";
const toRadix = (value: string) => value || EMPTY;
const fromRadix = <T extends string>(value: string) => (value === EMPTY ? "" : value) as T;

/** A list to choose one thing from, in place of the browser's own. Name it with `aria-label` or a `Field`. */
export function SelectMenu<T extends string>({
  items, value, defaultValue, onValueChange, open, defaultOpen, onOpenChange, placeholder = "Choose…",
  prefix, icon, flush = false, align = "start", side = "bottom", name, required, disabled,
  variant, size, "aria-label": label, className, ...rest
}: SelectMenuProps<T>) {
  const [current, setCurrent] = useControllableState<T | undefined>({ prop: value, defaultProp: defaultValue, onChange: onValueChange as (value: T | undefined) => void });
  // In a form it is as tall as the fields around it. Anywhere else it is a small control.
  const field = useFieldControl();
  const selected = items.find((item) => item.value === current);
  // A value that is not on the list is shown as it is, rather than as something else.
  const shown = selected?.label ?? (current || placeholder);
  const mark = selected?.icon ?? (icon ? <span className={cn("flex shrink-0", selected?.tone && TONE_INK[selected.tone])}>{icon}</span> : null);
  // In a toolbar an icon already marks the control; the arrow is for triggers without one.
  const quiet = variant === "ghost" && Boolean(mark);
  // Radix would send its stand-in for "" with a form, and take it for a choice where one is required.
  const none = selected?.value === "";

  return (
    <Select.Root
      value={selected ? toRadix(selected.value) : ""} onValueChange={(next) => { if (next) setCurrent(fromRadix<T>(next)); }}
      open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange} name={none ? undefined : name} required={none ? undefined : required} disabled={disabled}
    >
      <Select.Trigger
        data-slot="select-menu" aria-required={required || undefined} title={label ? `${label}: ${shown}` : undefined} aria-label={label ? `${label}: ${shown}` : undefined}
        className={cn(triggerVariants({ variant, size: size ?? (field.id ? "lg" : "default") }), quiet && "gap-2", flush && variant === "ghost" && "-mr-2 max-w-[calc(100%+8px)]", className)}
        {...field} {...rest}
      >
        {/* A quiet label that cannot show at least a few letters wraps out of sight and leaves its icon. */}
        <span className={cn("flex min-w-0 items-center gap-2", quiet && "h-5 flex-wrap overflow-hidden")}>
          {mark ? <span className="flex h-5 shrink-0 items-center">{mark}</span> : selected?.tone ? <Lamp mode="on" tone={selected.tone} /> : null}
          <span className={cn("truncate", !selected && !current && "text-muted-foreground", quiet && "max-w-max grow basis-12 leading-5 @max-md/composer:hidden")}>
            {prefix ? `${prefix}: ` : ""}{shown}
          </span>
        </span>
        {quiet ? null : <Sign name="open-menu" className="-mr-0.5" />}
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          data-slot="select-menu-content" position="popper" align={align} side={side} sideOffset={8} collisionPadding={12}
          className={cn(POPOVER_SURFACE, "z-130 max-h-[min(384px,var(--radix-select-content-available-height))] w-max max-w-[min(384px,calc(100vw-24px))] min-w-[max(var(--radix-select-trigger-width),240px)] overflow-hidden")}
        >
          <Select.Viewport className="py-1">
            {items.length === 0 ? <p className="m-0 px-3 py-2 text-muted-foreground">Nothing to choose from.</p> : null}
            {items.map((item, i) => (
              <Fragment key={item.value}>
                {item.divider && i > 0 ? <Select.Separator className="my-1 h-px bg-border" /> : null}
                <Select.Item
                  value={toRadix(item.value)} textValue={item.label} disabled={item.disabled}
                  className={cn(OPTION_ROW_GROW, HIGHLIGHT_SURFACE.highlighted, item.sublabel ? "py-1" : "items-center", "leading-5 outline-none data-disabled:cursor-default data-disabled:opacity-45 data-[state=checked]:font-medium")}
                >
                  {item.icon ? <span className="flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground">{item.icon}</span> : null}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <Select.ItemText asChild><Truncate>{item.label}</Truncate></Select.ItemText>
                    {item.sublabel ? <Truncate className="text-xs leading-4 font-normal text-muted-foreground">{item.sublabel}</Truncate> : null}
                  </span>
                  <span className="flex h-5 w-4 shrink-0 items-center"><Select.ItemIndicator><Sign name="tick" /></Select.ItemIndicator></span>
                </Select.Item>
              </Fragment>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
      {none && (name || required) ? <input name={name} required={required} disabled={disabled} value="" onChange={() => {}} tabIndex={-1} aria-hidden autoComplete="off" className="pointer-events-none sr-only" /> : null}
    </Select.Root>
  );
}
