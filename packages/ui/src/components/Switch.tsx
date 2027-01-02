"use client";

import type { ComponentProps } from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { cn } from "../lib/cn.js";
import { useFieldControl } from "../lib/field-context.js";

export interface SwitchProps extends Omit<ComponentProps<typeof SwitchPrimitive.Root>, "children" | "asChild"> {
  /** The words beside it. Without them, give an `aria-label` or put it in a `Field`. */
  label?: string;
}

/** On or off, at once. `className` goes on the label around it. */
export function Switch({ label, disabled, className, ...rest }: SwitchProps) {
  const field = useFieldControl();
  return (
    <label
      data-slot="switch"
      className={cn(
        "inline-flex w-fit items-start gap-2 text-sm leading-5 text-card-foreground",
        disabled ? "cursor-default opacity-45" : "cursor-pointer",
        className,
      )}
    >
      <SwitchPrimitive.Root
        disabled={disabled}
        className="my-0.5 flex h-4 w-7 rounded-(--round) shrink-0 cursor-[inherit] items-center border border-input bg-transparent p-0.5 transition-colors data-[state=checked]:border-foreground data-[state=checked]:bg-foreground"
        {...field}
        {...rest}
      >
        <SwitchPrimitive.Thumb className="block size-2.5 rounded-(--round) bg-input motion-safe:transition-transform data-[state=checked]:translate-x-3 data-[state=checked]:bg-background forced-colors:bg-[ButtonText]! forced-colors:forced-color-adjust-none" />
      </SwitchPrimitive.Root>
      {label ? <span className="min-w-0">{label}</span> : null}
    </label>
  );
}
