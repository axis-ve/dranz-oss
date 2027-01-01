"use client";

import { useCallback, useRef, type ComponentProps } from "react";
import type { ProviderId } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { lampGrain } from "../lib/lamps.js";
import { paceBetween } from "../lib/pace.js";
import { CELL, PITCH } from "../lib/pixel-canvas.js";
import { providerHues } from "../lib/provider-hues.js";
import { useBothRefs } from "../lib/use-both-refs.js";
import { usePixelCanvas, type PixelView } from "../lib/use-pixel-canvas.js";

export interface ActivityTraceProps extends Omit<ComponentProps<"div">, "children"> {
  /** About how many tokens the agent sent in each stretch of time. */
  activity: readonly number[];
  /** How long one stretch lasts, in ms. */
  activityMs: number;
  /** Colours the trace. Without one it takes the colour of the text. */
  provider?: ProviderId;
  /** When the agent started, in ms from the left edge. Give several traces one `span` and they share a clock. */
  offsetMs?: number;
  /** How long the agent has worked, or did. */
  durationMs?: number;
  /** How much time the full width stands for. */
  spanMs?: number;
  /** Marks the newest end: `live` for one that works, `wait` for one that waits for a person, `stop` for one that failed. */
  end?: "live" | "wait" | "stop";
}

const ROWS = 6;

/** What an agent did over time, printed in small squares: tall where it wrote a lot, a thin line where it was quiet. */
export function ActivityTrace({
  activity,
  activityMs,
  provider,
  offsetMs = 0,
  durationMs = activity.length * activityMs,
  spanMs = offsetMs + durationMs,
  end,
  className,
  ref,
  ...rest
}: ActivityTraceProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const draw = useCallback(
    ({ ctx, w, h, ink, wait, stop }: PixelView) => {
      const hues = providerHues(provider);
      const columns = Math.floor((w + PITCH - CELL) / PITCH);
      const columnMs = Math.max(1, spanMs) / columns;
      const floor = h - CELL;
      const first = Math.floor(offsetMs / columnMs);
      const last = Math.min(columns - 1, Math.floor((offsetMs + durationMs) / columnMs));
      const dot = (x: number, y: number, color: string, alpha: number) => {
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(x * PITCH, floor - y * PITCH, CELL, CELL);
      };
      for (let x = 0; x < columns; x++) {
        if (durationMs <= 0 || x < first || x > last) {
          if (x % 2 === 0) dot(x, 0, ink, 0.16);
          continue;
        }
        const height = paceBetween(activity, activityMs, x * columnMs - offsetMs, (x + 1) * columnMs - offsetMs) * ROWS;
        const color = hues.length ? hues[Math.floor(x / 3) % hues.length]! : ink;
        dot(x, 0, color, height > 0.3 ? 1 : 0.55);
        for (let y = 1; y < ROWS; y++) if (height - y > lampGrain(x, y)) dot(x, y, color, 1);
      }
      if (end && durationMs > 0) {
        const color = end === "wait" ? wait : end === "stop" ? stop : hues[0] ?? ink;
        for (let y = 0; y < ROWS; y++) dot(last, y, color, 1);
      }
    },
    [activity, activityMs, provider, offsetMs, durationMs, spanMs, end],
  );
  usePixelCanvas(boxRef, canvasRef, draw);

  return (
    <div ref={useBothRefs(boxRef, ref)} data-slot="activity-trace" aria-hidden className={cn("relative h-6 w-full min-w-0", className)} {...rest}>
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
    </div>
  );
}
