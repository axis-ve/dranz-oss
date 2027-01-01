import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { Lamp } from "./Lamp.js";
import { Truncate } from "./Text.js";

export interface MayRuleItem {
  /** What the agent wants to do. */
  label: string;
  /** What happens then: "Runs", "Asks first". */
  rule: string;
  /** Goes ahead without asking. */
  free: boolean;
}

export interface MayWindowProps extends Omit<ComponentProps<"ul">, "children"> {
  items: MayRuleItem[];
}

/** What may run, and what asks first. */
export function MayWindow({ items, className, ...rest }: MayWindowProps) {
  return (
    <ul
      data-slot="may-window"
      className={cn("m-0 w-full min-w-0 list-none divide-y divide-border overflow-clip rounded-lg border border-border bg-card px-3 py-0 text-sm text-foreground", className)}
      {...rest}
    >
      {items.map((item) => (
        <li key={item.label} className="flex h-8 items-center gap-2">
          <Lamp mode={item.free ? "on" : "hollow"} tone={item.free ? undefined : "wait"} />
          <Truncate className="flex-1">{item.label}</Truncate>
          <span className={cn("shrink-0", item.free ? "text-foreground" : "text-muted-foreground")}>{item.rule}</span>
        </li>
      ))}
    </ul>
  );
}
