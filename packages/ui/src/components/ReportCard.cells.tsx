import type { ComponentProps, CSSProperties } from "react";
import type { ProviderId } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { glassHues, hueAt, pageHue } from "../lib/provider-hues.js";

/** A sweep starts at its last colour. Antigravity's first is so close to ChatGPT's that one lamp could be either. */
const START = 0.86;

export interface ReportCardCellsProps extends Omit<ComponentProps<"span">, "children"> {
  provider: ProviderId;
  /** How many are on. */
  lit: number;
  cells?: number;
  /** Half light, for something that is still filling up. */
  dim?: boolean;
  /** How many lamps came before these in the same strip, so they come on one after another. */
  after?: number;
}

/** A fine row of lamps in an agent's colour. Say the number in words beside it. */
export function ReportCardCells({ provider, lit, cells = 10, dim = false, after = 0, className, ...rest }: ReportCardCellsProps) {
  const hues = glassHues(provider);
  return (
    <span data-slot="agent-cells" aria-hidden className={cn("inline-flex shrink-0 gap-px", className)} {...rest}>
      {Array.from({ length: cells }, (_, i) => (
        <span key={i} className="h-2 w-0.75 bg-foreground/15">
          {i < lit ? (
            <span
              className={cn("block size-full bg-foreground forced-colors:bg-[CanvasText]! motion-safe:animate-[lit-on_40ms_steps(1,end)_var(--on-at)_backwards]", dim && "opacity-50")}
              style={{ "--on-at": `${(after + i) * 40}ms`, ...(hues.length > 0 && { background: pageHue(hueAt(hues, i / cells + START)) }) } as CSSProperties}
            />
          ) : null}
        </span>
      ))}
    </span>
  );
}
