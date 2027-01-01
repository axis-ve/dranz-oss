"use client";

import { useEffect, type RefObject } from "react";
import { openCanvas } from "./pixel-canvas.js";
import { watchTheme } from "./watch-theme.js";

/** What a drawing gets: the canvas, its size and the colours of the theme there. */
export type PixelView = NonNullable<ReturnType<typeof openCanvas>>;

/**
 * Keeps a drawing made of small squares as wide as its box and in the colours of its theme. With
 * `everyMs` it is drawn again at that pace while it is on screen, unless the reader wants less motion.
 * `draw` has to be stable: wrap it in `useCallback`.
 */
export function usePixelCanvas(boxRef: RefObject<HTMLElement | null>, canvasRef: RefObject<HTMLCanvasElement | null>, draw: (view: PixelView, now: number) => void, everyMs?: number): void {
  useEffect(() => {
    const box = boxRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;
    const paint = (now = 0) => {
      const view = openCanvas(box, canvas);
      if (view) draw(view, now);
    };
    paint();
    const sized = new ResizeObserver(() => paint());
    sized.observe(box);
    const stopWatching = watchTheme(box, () => paint());

    let timer: number | undefined;
    let seen: IntersectionObserver | undefined;
    if (everyMs && typeof IntersectionObserver !== "undefined" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      seen = new IntersectionObserver(([entry]) => {
        window.clearInterval(timer);
        if (entry?.isIntersecting) timer = window.setInterval(() => paint(performance.now()), everyMs);
      });
      seen.observe(box);
    }
    return () => {
      sized.disconnect();
      stopWatching();
      seen?.disconnect();
      window.clearInterval(timer);
    };
  }, [boxRef, canvasRef, draw, everyMs]);
}
