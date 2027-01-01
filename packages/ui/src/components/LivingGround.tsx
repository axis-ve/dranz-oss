"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { useBothRefs } from "../lib/use-both-refs.js";

export interface LivingGroundProps extends Omit<ComponentProps<"canvas">, "children"> {
  /** Rings are drawn only while it is "busy". */
  mood?: "calm" | "busy" | "asleep";
  /** Change it to send one ring, for example the number of events so far. */
  pulseKey?: string | number;
  /** What the rings go around, beside the page's own text. */
  quietSelector?: string;
}

/** Chrome that sits beside the reading column and stays clear by its own box. */
const DEFAULT_QUIET = "header, aside, nav, [role='dialog']";
/** Anything a person reads or presses inside the page. Its full column stays clear. What holds these is often as wide as the page and would leave no margin. */
const CONTENT = "main :is(h1, h2, h3, h4, p, li, pre, img, input, textarea, button, canvas)";
const PITCH = 16;
const CELL = 4;
const SHORE = 48;
const FRAME_MS = 80;
const SPEED = 420;
const BAND = 40;

/**
 * Empty page when nothing happens. While work runs, each new event sends one ring of
 * small cells through the open margins. It never enters the column a person reads,
 * and it draws nothing on a screen without margins or with reduced motion.
 */
export function LivingGround({ mood = "calm", pulseKey, quietSelector = DEFAULT_QUIET, className, ref, ...rest }: LivingGroundProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const stop = () => stopRef.current?.();
    window.addEventListener("resize", stop);
    return () => { window.removeEventListener("resize", stop); stop(); };
  }, []);

  // One ring at a time: events that arrive while it travels do not restart it.
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || mood !== "busy" || stopRef.current) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const width = window.innerWidth;
    const height = window.innerHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = getComputedStyle(canvas).color;

    // Scrolling moves text up and down, so a column with content is closed from top to bottom.
    let left = Infinity;
    let right = -Infinity;
    for (const el of document.querySelectorAll(CONTENT)) {
      const r = el.getBoundingClientRect();
      // This canvas fills the page, and is no content wherever an app puts it.
      if (r.width === 0 || el === canvas) continue;
      left = Math.min(left, r.left);
      right = Math.max(right, r.right);
    }
    const chrome = Array.from(document.querySelectorAll(quietSelector), (el) => el.getBoundingClientRect());

    const originX = (left + right) / 2;
    const cells: Array<{ x: number; y: number; distance: number }> = [];
    for (let y = PITCH; y < height - PITCH; y += PITCH) {
      for (let x = PITCH; x < width - PITCH; x += PITCH) {
        if (x > left - SHORE && x < right + SHORE) continue;
        if (chrome.some((r) => x > r.left - PITCH && x < r.right + PITCH && y > r.top - PITCH && y < r.bottom + PITCH)) continue;
        cells.push({ x, y, distance: Math.hypot(x - originX, y - height) });
      }
    }
    if (cells.length === 0 || !Number.isFinite(originX)) return;

    const near = Math.min(...cells.map((c) => c.distance));
    const far = Math.max(...cells.map((c) => c.distance)) + BAND;
    const start = performance.now();
    const timer = window.setInterval(() => {
      const radius = near + ((performance.now() - start) / 1000) * SPEED;
      if (radius > far) { stopRef.current?.(); return; }
      ctx.clearRect(0, 0, width, height);
      for (const cell of cells) {
        const behind = radius - cell.distance;
        if (behind < 0 || behind > BAND) continue;
        ctx.globalAlpha = behind < BAND / 2 ? 0.32 : 0.14;
        ctx.fillRect(cell.x, cell.y, CELL, CELL);
      }
    }, FRAME_MS);
    stopRef.current = () => { window.clearInterval(timer); ctx.clearRect(0, 0, width, height); stopRef.current = null; };
  }, [mood, pulseKey, quietSelector]);

  return (
    <canvas ref={useBothRefs(canvasRef, ref)} data-slot="living-ground" className={cn("pointer-events-none fixed inset-0 z-0 size-full text-foreground", className)} aria-hidden="true" {...rest} />
  );
}
