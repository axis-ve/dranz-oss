"use client";

import { useRef } from "react";

export const NO_HUES: readonly string[] = [];

/** Tracks provider hue changes so new colours can wash across the lamps over `durationMs`. */
export function useHueTransition(hues: readonly string[], durationMs: number) {
  const dye = hues.join();
  const state = useRef({ now: dye, before: "", since: -durationMs });
  return {
    dye,
    read(now = performance.now()) {
      if (state.current.now !== dye) state.current = { now: dye, before: state.current.now, since: now };
      const { now: cur, before, since } = state.current;
      return { fresh: cur ? cur.split(",") : undefined, old: before ? before.split(",") : undefined, since };
    },
  };
}

/**
 * Watches `box` resizes and optionally ticks `onTick` only while `box` is visible on screen
 * and the tab is active — preventing idle/hidden canvases from burning CPU or GPU.
 */
export function watchLampLoop(box: Element, onResize: () => void, intervalMs?: number, onTick?: () => void): () => void {
  let visible = true;
  let timer = 0;

  const stopTimer = () => {
    if (timer) {
      window.clearInterval(timer);
      timer = 0;
    }
  };

  const syncTimer = () => {
    if (!intervalMs || !onTick) return;
    const shouldRun = visible && !document.hidden;
    if (shouldRun && !timer) {
      timer = window.setInterval(() => {
        if (!document.hidden && visible) onTick();
      }, intervalMs);
    } else if (!shouldRun && timer) {
      stopTimer();
    }
  };

  const resize = new ResizeObserver(onResize);
  resize.observe(box);

  let intersection: IntersectionObserver | undefined;
  if (typeof IntersectionObserver !== "undefined") {
    intersection = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (visible) onResize();
      syncTimer();
    });
    intersection.observe(box);
  }

  const onVisibility = () => {
    if (!document.hidden && visible) onResize();
    syncTimer();
  };
  document.addEventListener("visibilitychange", onVisibility);
  syncTimer();

  return () => {
    resize.disconnect();
    intersection?.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    stopTimer();
  };
}
