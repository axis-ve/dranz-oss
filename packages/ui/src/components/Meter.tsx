import type { ComponentProps } from "react";
import type { LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";
import { Truncate } from "./Text.js";

export interface MeterProps extends Omit<ComponentProps<"div">, "children"> {
  /** What is measured. */
  label: string;
  /** The figure in words, shown on the right: "$4.20 of $10". */
  valueText: string;
  /** From 0 to 1. */
  ratio: number;
  /** How many cells the bar has. */
  cells?: number;
  /** Colours the cells: "wait" close to a limit, "stop" over it. */
  tone?: LitTone;
  /** Smaller words, to stand in a row with small figures such as the companion's. */
  dense?: boolean;
}

const LIT_CLASS = { none: "bg-foreground", wait: "bg-wait", ok: "bg-ok", stop: "bg-stop" } as const;

/** A bar of square cells for how much of something is used: spend, context, space. */
export function Meter({ label, valueText, ratio, cells = 24, tone, dense = false, className, ...rest }: MeterProps) {
  const clamped = Math.max(0, Math.min(1, ratio));
  const lit = clamped > 0 ? Math.max(1, Math.round(clamped * cells)) : 0;

  return (
    <div data-slot="meter" className={cn("flex min-w-0 flex-col gap-2", className)} {...rest}>
      <div className={cn("flex items-baseline justify-between gap-3", dense ? "text-xs" : "text-sm")}>
        <Truncate className="text-muted-foreground">{label}</Truncate>
        <span className="shrink-0 text-right font-medium whitespace-nowrap tabular-nums text-foreground">{valueText}</span>
      </div>
      <div
        className="flex w-full gap-0.5"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
        aria-valuetext={valueText}
      >
        {Array.from({ length: cells }, (_, i) => (
          <i
            key={i}
            className={cn(
              "h-2 min-w-0 flex-1 rounded-(--round)",
              i < lit ? LIT_CLASS[tone ?? "none"] : "bg-foreground/12",
            )}
          />
        ))}
      </div>
    </div>
  );
}
