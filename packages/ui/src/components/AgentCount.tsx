"use client";

import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { countText } from "../lib/format.js";
import { Button } from "./Button.js";

/** The most agents that may work at once. */
export const MOST_AGENTS = 8;

export interface AgentCountProps extends Omit<ComponentProps<"div">, "children" | "onChange"> {
  value: number;
  onValueChange?: (agents: number) => void;
  /** `lg` (32px) beside a text field, else 28px. */
  size?: "default" | "lg";
}

/** How many agents work at once, from one to eight. */
export function AgentCount({ value, onValueChange, size = "lg", className, ...rest }: AgentCountProps) {
  const now = Math.min(MOST_AGENTS, Math.max(1, value));
  return (
    <div role="group" aria-label="Agents at once" className={cn("flex shrink-0 items-center overflow-clip rounded-md border border-border", size === "lg" ? "h-(--control)" : "h-(--control-compact)", className)} {...rest}>
      <Button variant="ghost" iconOnly sign="minus" className="h-full w-(--control-compact)" aria-label="One agent fewer" disabled={now <= 1 || !onValueChange} onClick={() => onValueChange?.(now - 1)} />
      <span className="w-16 text-center tabular-nums">{countText(now, "agent")}</span>
      <Button variant="ghost" iconOnly sign="plus" className="h-full w-(--control-compact)" aria-label="One agent more" disabled={now >= MOST_AGENTS || !onValueChange} onClick={() => onValueChange?.(now + 1)} />
    </div>
  );
}
