import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { gridToSvgPath } from "../lib/faces-data.js";
import { lampRows } from "../lib/lamp-type.js";

export interface FigureProps extends Omit<ComponentProps<"span">, "children"> {
  /** Digits, letters and a few signs. Anything else shows as a gap. */
  value: string;
  /** Pixels a cell. */
  unit?: number;
}

/** Small figures, five cells high and mostly three wide, for key hints and counts. */
export function Figure({ value, unit = 2, className, ...rest }: FigureProps) {
  const rows = lampRows(value);
  const width = rows[0]?.length ?? 3;
  const d = gridToSvgPath(rows);

  return (
    <span data-slot="figure" role="img" aria-label={value} className={cn("inline-block shrink-0 align-middle leading-none", className)} {...rest}>
      <svg
        className="block fill-current [shape-rendering:crispEdges]"
        aria-hidden="true"
        width={width * unit}
        height={5 * unit}
        viewBox={`0 0 ${width} 5`}
      >
        <path d={d} />
      </svg>
    </span>
  );
}
