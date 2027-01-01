import type { SVGProps } from "react";
import { cn } from "../lib/cn.js";

export interface DranzMarkProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height"> {
  size?: number;
}

/** The two halves of the mark, in a 100 by 100 box. The second is the first turned half way round. */
export const DRANZ_MARK_PATHS = [
  "M34.94 15.83 Q37 13 40.5 13 L45.5 13 Q48 13 47.1 15.33 L38.17 38.4 Q36 44 42 44 L50 44 Q52 44 51.23 45.85 L47.77 54.15 Q47 56 45 56 L33 56 Q27 56 30.14 61.12 L44.69 84.87 Q46 87 43.5 87 L36.5 87 Q33 87 31.15 84.03 L13.17 55.1 Q10 50 13.54 45.15 Z",
  "M65.06 84.17 Q63 87 59.5 87 L54.5 87 Q52 87 52.9 84.67 L61.83 61.6 Q64 56 58 56 L50 56 Q48 56 48.77 54.15 L52.23 45.85 Q53 44 55 44 L67 44 Q73 44 69.86 38.88 L55.31 15.13 Q54 13 56.5 13 L63.5 13 Q67 13 68.85 15.97 L86.83 44.9 Q90 50 86.46 54.85 Z",
] as const;

/**
 * Official Dranz Fulcrum geometric brand mark.
 * Owned by Neo Intelligence Tech, Inc. (dranz.ai).
 */
export function DranzMark({ size = 20, className, ...rest }: DranzMarkProps) {
  const height = Math.round((size * 78) / 84);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={height}
      viewBox="8 11 84 78"
      aria-hidden="true"
      className={cn("block shrink-0", className)}
      {...rest}
    >
      <path
        fill="currentColor"
        d={DRANZ_MARK_PATHS[0]}
      />
      <path
        fill="currentColor"
        d={DRANZ_MARK_PATHS[1]}
      />
    </svg>
  );
}
