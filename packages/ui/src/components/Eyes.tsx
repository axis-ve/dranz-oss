"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { faceForState, gridToSvgPath, STATE_BEST, STATE_TONE, type CloakyState } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";

export interface EyesProps extends Omit<ComponentProps<"span">, "children"> {
  state: CloakyState;
  /** Moves. It stays still for people who ask for less motion. */
  live?: boolean;
  /** Overrides the colour the state brings. */
  tone?: "wait" | "ok" | "stop";
}

const TONE_CLASS = { wait: "text-wait", ok: "text-ok", stop: "text-stop" } as const;

/**
 * Compact 28x14 (2px a cell) pixel eyes for any of Cloaky's 18 states.
 * Without a tone they take the text colour around them, so they hold on glass and on paper.
 * Steps at 8fps when `live` is true and reduced motion is off.
 */
export function Eyes({ state, live = false, tone, className, ...rest }: EyesProps) {
  const [t, setT] = useState(() => STATE_BEST[state] ?? 0.5);

  useEffect(() => {
    setT(STATE_BEST[state] ?? 0.5);
    if (!live) return;
    if (typeof window === "undefined") return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (still.matches) return;
    const id = window.setInterval(() => {
      if (!document.hidden) setT((performance.now() / 1000) % 6);
    }, 125);
    return () => window.clearInterval(id);
  }, [state, live]);

  const { eyes, x = 0, y = 0 } = faceForState(state, t);
  const combined = Array.from({ length: 7 }, (_, i) =>
    `${(eyes[0][i] ?? "").padEnd(5, ".")}....${(eyes[1][i] ?? "").padEnd(5, ".")}`,
  );
  const resolvedTone = tone ?? STATE_TONE[state];

  return (
    <span
      className={cn(
        "inline-block h-3.5 w-7 shrink-0 leading-none",
        resolvedTone && TONE_CLASS[resolvedTone],
        className,
      )}
      data-slot="eyes"
      data-tone={resolvedTone}
      aria-hidden="true"
      {...rest}
    >
      <svg
        className="block overflow-visible fill-current [shape-rendering:crispEdges]"
        width="28"
        height="14"
        viewBox="0 0 14 7"
      >
        <path fillOpacity={1} d={gridToSvgPath(combined, "#", x, y)} />
        <path fillOpacity={0.5} d={gridToSvgPath(combined, "o", x, y)} />
        <path fillOpacity={0.28} d={gridToSvgPath(combined, "-", x, y)} />
      </svg>
    </span>
  );
}
