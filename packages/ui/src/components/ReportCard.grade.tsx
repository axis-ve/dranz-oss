import type { ComponentProps, CSSProperties } from "react";
import type { ReportGrade } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";

const LETTERS: Record<ReportGrade, string[]> = {
  A: ["..###..", ".#####.", "##...##", "##...##", "#######", "#######", "##...##", "##...##", "##...##"],
  B: ["######.", "#######", "##...##", "##..##.", "######.", "##...##", "##...##", "#######", "######."],
  C: [".#####.", "#######", "##...##", "##.....", "##.....", "##.....", "##...##", "#######", ".#####."],
  D: ["#####..", "######.", "##..###", "##...##", "##...##", "##...##", "##..###", "######.", "#####.."],
};
const WIDE = 7;
const TALL = 9;

export interface ReportCardGradeProps extends Omit<ComponentProps<"svg">, "children"> {
  grade: ReportGrade;
  /** `large` stands on a bed of dark lamps and comes on from the bottom, row by row. */
  size?: "small" | "large";
}

/** A grade spelled in lamps, in the colour of the text around it. */
export function ReportCardGrade({ grade, size = "small", className, ...rest }: ReportCardGradeProps) {
  const large = size === "large";
  const edge = large ? 2 : 0;
  const pitch = large ? 4 : 2;
  const lamp = large ? 3 : 2;
  const [cols, rows] = [WIDE + edge * 2, TALL + edge * 2];
  return (
    <svg
      data-slot="grade-lamps"
      role="img"
      aria-label={`Grade ${grade}`}
      width={cols * pitch - (pitch - lamp)}
      height={rows * pitch - (pitch - lamp)}
      shapeRendering="crispEdges"
      className={cn("block shrink-0 fill-current", className)}
      {...rest}
    >
      {Array.from({ length: rows * cols }, (_, i) => {
        const x = i % cols;
        const y = Math.floor(i / cols);
        const on = LETTERS[grade][y - edge]?.[x - edge] === "#";
        if (!on && !large) return null;
        return (
          <rect
            key={i}
            x={x * pitch}
            y={y * pitch}
            width={lamp}
            height={lamp}
            className={on ? cn(large && "motion-safe:animate-[lit-on_60ms_steps(1,end)_var(--on-at)_backwards]") : "opacity-5"}
            style={on && large ? ({ "--on-at": `${240 + (rows - y) * 45}ms` } as CSSProperties) : undefined}
          />
        );
      })}
    </svg>
  );
}
