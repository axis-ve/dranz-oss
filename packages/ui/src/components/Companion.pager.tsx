"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { faceForState, STATE_BEST, STATE_TONE, type CloakyState } from "../lib/faces-data.js";
import { LAMP, LAMP_TONE, lampGrain, UNLIT } from "../lib/lamps.js";
import { lampPages, lampRows } from "../lib/lamp-type.js";
import { hueAt } from "../lib/provider-hues.js";
import { useBothRefs } from "../lib/use-both-refs.js";
import { NO_HUES, useHueTransition, watchLampLoop } from "../lib/companion-loop.js";

const ROWS = 13;
/** Dark lamps kept free at both ends, so words never press against the edge. */
const MARGIN = 4;
const HOLD_MS = 2_600;
const TICK_MS = 70;
const STRIP_MS = 500;

/** A small hood for the pager, as half widths of the cloth and of the opening in it, row by row. */
const CLOTH = [5, 7, 8, 8, 9, 9, 9, 9, 9, 9, 9, 9, 9];
const OPENING = [0, 0, 5, 6, 7, 7, 7, 7, 7, 7, 6, 5, 0];
const HOOD = 18;
/** Where the first eye starts, and how far it is to the second. */
const EYE = { x: 3, y: 3, step: 7 };

export interface CompanionPagerProps extends Omit<ComponentProps<"div">, "children"> {
  /** What to spell out, one after another. Lines that do not fit are turned over between words. Signs it has no letter for stay dark. */
  lines: string[];
  /** Its tone colours the words. */
  state: CloakyState;
  /** Puts the companion's hood in front of the words. */
  hood?: boolean;
  /** Lifts his eyes, as when the pointer is on the pager. */
  peek?: boolean;
  /** Colours for the cloth and for the bottom row, from `glassHues`. New ones come in from the left. */
  hues?: readonly string[];
}

/** One line of lamps, like a pager: words light up from the left, hold, then turn over. Hidden from screen readers, so say the words beside it. */
export function CompanionPager({ lines, state, hood = false, peek = false, hues = NO_HUES, className, ref, ...rest }: CompanionPagerProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hoodSince = useRef(0);
  const peeking = useRef(peek);
  peeking.current = peek;
  const copy = lines.join("\n");
  const hue = useHueTransition(hues, STRIP_MS);

  useEffect(() => {
    hoodSince.current = performance.now();
  }, [hood]);

  useEffect(() => {
    const box = boxRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!box || !canvas || !ctx) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const tone = STATE_TONE[state];
    const lit = tone ? LAMP_TONE[tone] : LAMP.lit;
    const began = performance.now();
    const { fresh, old, since } = hue.read(began);
    let lastKey = "";
    let cachedCols = -1;
    let cachedPages: string[] = [];
    let cachedPageText = "";
    let cachedRows: string[] = [];

    const draw = (force = false) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(box.clientWidth * dpr);
      const height = Math.round(box.clientHeight * dpr);
      if (!width || !height) return;

      // Whole device pixels, so every lamp is the same size at any display scale.
      const pitch = Math.max(2, Math.floor(height / ROWS));
      const cell = pitch - Math.max(1, Math.round(pitch * 0.25));
      const cols = Math.floor(width / pitch);
      const start = MARGIN + (hood ? HOOD + 2 : 0);
      const time = performance.now();
      const moving = !still.matches;
      if (cols !== cachedCols) {
        cachedCols = cols;
        cachedPages = copy.split("\n").flatMap((line) => lampPages(line, cols - start - MARGIN));
        cachedPageText = "";
      }
      const pages = cachedPages;
      const page = pages.length > 1 ? Math.floor((time - began) / HOLD_MS) % pages.length : 0;
      const shown = pages.length > 1 ? (time - began) % HOLD_MS : time - began;
      const pageText = pages[page] ?? "";
      if (pageText !== cachedPageText) {
        cachedPageText = pageText;
        cachedRows = lampRows(pageText);
      }
      const maxEdge = cachedRows[0]?.length ?? 0;
      const rawEdge = moving ? Math.floor(shown / 16) : maxEdge + 1;
      const edge = rawEdge > maxEdge ? maxEdge + 1 : rawEdge;
      const filled = moving ? Math.min(1, (time - since) / STRIP_MS) : 1;
      const dyeing = filled < 1;
      const multiHue = Boolean(fresh && fresh.length > 1) || Boolean(dyeing && old && old.length > 1);
      const rise = hood ? (moving ? Math.max(0, ROWS - Math.floor((time - hoodSince.current) / 30)) : 0) : 0;
      const face = hood ? faceForState(state, moving ? (time / 1000) % 6 : (STATE_BEST[state] ?? 0.5)) : null;
      const lift = hood && peeking.current ? -1 : 0;

      // Cheap O(1) key before allocating any canvas arrays: skips 100% of work when the pager is at rest.
      const hueTick = multiHue && moving ? Math.floor(time / 180) : 0;
      const frameKey = `${width}x${height}:${page}:${edge}:${dyeing ? Math.round(filled * 24) : 24}:${hueTick}:${rise}:${lift}:${face ? `${face.x ?? 0},${face.y ?? 0},${face.eyes[0]?.join("|")}` : ""}`;
      if (!force && frameKey === lastKey) return;
      lastKey = frameKey;

      const dyeAt = (x: number) => {
        const colours = x / cols < filled ? fresh : old;
        return colours && hueAt(colours, x / cols, moving ? time : 0);
      };

      const picture: Array<[color: string, alpha: number]> = Array.from({ length: ROWS * cols }, (_, i) => {
        const colour = i >= (ROWS - 1) * cols ? dyeAt(i % cols) : undefined;
        return colour ? [colour, 1] : [LAMP.bone, UNLIT];
      });
      const light = (x: number, y: number, color: string, alpha = 1) => {
        if (y >= 0 && y < ROWS && x >= 0 && x < cols) picture[y * cols + x] = [color, alpha];
      };

      if (hood && face) {
        // It comes up from behind the lip as the big one goes down.
        const middle = HOOD / 2;
        const within = (half: number, x: number) => x >= middle - half && x < middle + half;
        for (let y = 0; y < ROWS; y++) {
          for (let x = 0; x < HOOD; x++) {
            if (!within(CLOTH[y]!, x) || within(OPENING[y]!, x)) continue;
            const bone = 1.2 - y / ROWS > lampGrain(x, y);
            const colour = bone ? undefined : dyeAt(MARGIN + x);
            light(MARGIN + x, y + rise, colour ?? LAMP.bone, bone ? 1 : colour ? 0.8 : 0.5);
          }
        }
        face.eyes.forEach((eye, side) =>
          eye.forEach((row, down) =>
            [...row].forEach((mark, along) => {
              const x = EYE.x + side * EYE.step + along + (face.x ?? 0);
              const y = EYE.y + down + (face.y ?? 0) + lift;
              if ((mark === "#" || mark === "o") && within(OPENING[y] ?? 0, x)) light(MARGIN + x, y + rise, lit, mark === "#" ? 1 : 0.45);
            }),
          ),
        );
      }
      cachedRows.forEach((row, y) =>
        [...row].forEach((mark, x) => {
          if (x === edge) light(start + x, 4 + y, lit, 0.45);
          else if (x < edge && mark === "#") light(start + x, 4 + y, lit);
        }),
      );

      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      } else {
        ctx.clearRect(0, 0, width, height);
      }
      const left = Math.floor((width - cols * pitch) / 2);
      const top = Math.floor((height - ROWS * pitch) / 2);
      picture.forEach(([color, alpha], i) => {
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(left + (i % cols) * pitch, top + Math.floor(i / cols) * pitch, cell, cell);
      });
      ctx.globalAlpha = 1;
    };

    draw(true);
    return watchLampLoop(box, () => draw(true), TICK_MS, () => draw(false));
  }, [copy, state, hood, hue.dye]);

  return (
    <div data-slot="lamp-line" aria-hidden ref={useBothRefs(boxRef, ref)} className={cn("relative h-10 w-full overflow-clip rounded-lg bg-(--hood)", className)} {...rest}>
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
    </div>
  );
}
