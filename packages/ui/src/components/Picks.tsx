"use client";

import type { ComponentProps, ReactNode } from "react";
import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { cn } from "../lib/cn.js";
import { useFieldControl } from "../lib/field-context.js";

export interface PickOption<T extends string = string> {
  value: T;
  label: string;
  /** Before the label, such as a `ProviderIcon` or a `Sign`. */
  icon?: ReactNode;
  /** More about it, on hover. */
  title?: string;
  disabled?: boolean;
}

export interface PicksProps<T extends string = string>
  extends Omit<ComponentProps<"div">, "children" | "value" | "defaultValue" | "onChange" | "dir"> {
  items: ReadonlyArray<PickOption<T>>;
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  /** `lg` (32px) beside a text field or primary CTA. Left out, it is 28px, and 32px inside a `Field`. */
  size?: "default" | "lg" | "dense";
  disabled?: boolean;
}

/** Joined cells: pick one of a few and see them all at once. Name it with `aria-label` or a `Field`. */
export function Picks<T extends string>({ items, value, defaultValue, onValueChange, size, disabled, className, ...rest }: PicksProps<T>) {
  const [current, setCurrent] = useControllableState<T | "">({ prop: value, defaultProp: defaultValue ?? "", onChange: onValueChange as (value: T | "") => void });
  // In a form it is as tall as the fields around it. Anywhere else it is a compact 28px control.
  const field = useFieldControl();
  const resolvedSize = size ?? (field.id ? "lg" : "default");
  return (
    <ToggleGroup.Root
      type="single"
      data-slot="picks"
      value={current}
      // Pressing the chosen one would clear it, and one is always chosen.
      onValueChange={(next) => {
        if (next) setCurrent(next as T);
      }}
      disabled={disabled}
      className={cn(
        "inline-flex w-fit max-w-full rounded-md divide-x divide-border overflow-x-auto border border-border bg-background [scrollbar-width:none] data-disabled:opacity-45",
        resolvedSize === "lg" ? "h-(--control)" : "h-(--control-compact)",
        className,
      )}
      {...field}
      // The words of a Field name a control the browser knows. This is a group, so it points at them itself.
      aria-labelledby={field.id && !rest["aria-label"] ? `${field.id}-label` : undefined}
      {...rest}
    >
      {items.map((item) => (
        <ToggleGroup.Item
          key={item.value}
          value={item.value}
          title={item.title}
          disabled={item.disabled}
          className={cn(
            resolvedSize === "lg" ? "px-3" : "px-2",
            "inline-flex h-full shrink-0 cursor-pointer items-center gap-2 font-sans text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:-outline-offset-4 disabled:cursor-default disabled:opacity-45",
            "data-[state=on]:bg-foreground/12 data-[state=on]:font-medium data-[state=on]:text-foreground",
            "forced-colors:data-[state=on]:bg-[Highlight] forced-colors:data-[state=on]:text-[HighlightText] forced-colors:data-[state=on]:forced-color-adjust-none",
          )}
        >
          {item.icon}
          {item.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
