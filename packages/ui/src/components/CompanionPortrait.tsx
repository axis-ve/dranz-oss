"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { faceForState, STATE_BEST, STATE_TONE, type CloakyState, type LitTone } from "../lib/faces-data.js";
import { LAMP, LAMP_TONE, lampGrain, UNLIT } from "../lib/lamps.js";
import { hueAt } from "../lib/provider-hues.js";
import { NO_HUES, useHueTransition, watchLampLoop } from "../lib/companion-loop.js";

const LADDER = [0, 0.07, 0.16, 0.28, 0.5, 1];

/** Rounds to a step of the ladder. Between two steps it mixes them lamp by lamp, so the light falls off without a hard line. */
function snapStrength(v: number, x: number, y: number): number {
  const above = LADDER.findIndex((step) => step >= v);
  if (above < 0) return 1;
  if (above === 0) return 0;
  const [low, high] = [LADDER[above - 1]!, LADDER[above]!];
  return (v - low) / (high - low) > lampGrain(x, y) ? high : low;
}

/** How long new colours take to rise from the hem to the crown. */
const DYE_MS = 900;

/** The hood is 32 lamps high. Its hem is 4 wider on each side. */
const TALL = 32;
const SHOULDER = 4;
const WIDE = TALL + SHOULDER * 2;

const HOOD_PATH =
  "M52 -3 C36 -2 14 14 8 38 C5 56 1 68 -9 84 L-9 130 L109 130 L109 84 C99 68 95 56 92 38 C86 14 67 -1 52 -3Z";
const OPENING_PATH =
  "M50 15 C31 17 20.5 31 20.5 49 C20.5 69 32 80 50 80 C68 80 79.5 69 79.5 49 C79.5 31 69 17 50 15Z";

export interface CompanionPortraitProps extends Omit<ComponentProps<"div">, "children"> {
  state: CloakyState;
  /** Overrides the eye colour the state brings. */
  tone?: LitTone;
  /** Lamps across. */
  cols?: number;
  /** Colours in the folds of the cloth, from `glassHues`. Fully lit cloth keeps its own. New ones rise from the hem. */
  hues?: readonly string[];
  /** The eyes follow the pointer while the state is "ready". */
  watch?: boolean;
  /** Moves. It stays still for people who ask for less motion. */
  live?: boolean;
  /** Accessible name. */
  label?: string;
}

/** A hooded face on a wall of square lamps, with 18 moods. It fills its parent. Show one moving wall at a time. */
export function CompanionPortrait({
  state,
  tone,
  cols = 38,
  live = true,
  hues = NO_HUES,
  watch = false,
  label = `Companion ${state}`,
  className,
  ...rest
}: CompanionPortraitProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hue = useHueTransition(hues, DYE_MS);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const resolvedTone = tone ?? STATE_TONE[state];
    const eyeHex = resolvedTone ? LAMP_TONE[resolvedTone] : LAMP.lit;
    const hoodPath2d = new Path2D(HOOD_PATH);
    const openingPath2d = new Path2D(OPENING_PATH);

    // The hood's outline once, as a mask of lamps.
    const mask = document.createElement("canvas");
    mask.width = WIDE;
    mask.height = TALL;
    const outline = mask.getContext("2d")!;
    outline.translate(SHOULDER, 0);
    outline.scale(TALL / 100, TALL / 100);
    outline.fill(hoodPath2d);
    outline.globalCompositeOperation = "destination-out";
    outline.fill(openingPath2d);
    const maskData = outline.getImageData(0, 0, WIDE, TALL).data;

    const moving = live && !still.matches;
    const { fresh, old, since } = hue.read();
    const dyeing = () => moving && performance.now() - since < DYE_MS;

    // Cache bounding box on resize/scroll instead of forcing synchronous layout reflow on every pointermove pixel.
    let cachedRect: DOMRect | null = null;
    const refreshRect = () => {
      cachedRect = wrap.getBoundingClientRect();
    };
    const look = { x: 0, y: 0 };
    let lookFrame = 0;
    let lastFrameKey = "";

    const draw = (t: number, force = false) => {
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (!w || !h) return;

      // A lamp needs four pixels to show its gap. On an ordinary screen a small wall is drawn larger and scaled down.
      const dpr = Math.max(Math.min(window.devicePixelRatio || 1, 2), Math.ceil((4 * cols) / w));
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);

      const face = faceForState(state, t);
      const fx = look.x || (face.x ?? 0);
      const fy = look.y || (face.y ?? 0);
      const now = performance.now();
      const activeDye = dyeing();
      const risen = activeDye ? (now - since) / DYE_MS : 1;
      // Quantize subtle idle breath to 12 gentle steps per 6s cycle so unchanged frames skip GPU repaints cleanly.
      const breathBucket = moving ? Math.floor((t / 6) * 12) : 0;
      const frameKey = `${pw}x${ph}:${fx},${fy}:${face.eyes[0]?.join("|")}:${face.eyes[1]?.join("|")}:${breathBucket}:${activeDye ? Math.round(risen * 24) : 24}`;
      if (!force && frameKey === lastFrameKey) return;
      lastFrameKey = frameKey;

      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }

      // Whole device pixels, so every lamp has the same size and hard edges
      const pitch = Math.max(2, Math.floor(pw / cols));
      const left = Math.floor((pw - pitch * cols) / 2);
      const spare = Math.ceil(left / pitch);
      const rows = Math.max(24, Math.ceil(ph / pitch));
      const pad = Math.max(1, Math.round(pitch * 0.2));
      const cell = Math.max(1, pitch - pad);

      // The black behind the lamps is the box's own, so it follows the theme.
      ctx.clearRect(0, 0, pw, ph);

      const startX = Math.floor((cols - TALL) / 2);
      // He stands on the bottom edge, so the cloth never ends in mid-air.
      const startY = Math.max(1, rows - TALL);
      const breathTime = (breathBucket / 12) * 6;

      for (let ry = 0; ry < rows; ry++) {
        for (let rx = -spare; rx < cols + spare; rx++) {
          const mx = rx - startX + SHOULDER;
          const my = ry - startY;
          const alpha = mx >= 0 && mx < WIDE && my >= 0 && my < TALL ? maskData[(my * WIDE + mx) * 4 + 3]! / 255 : 0;
          let strength = 0;
          if (alpha > 0.15) {
            // One slow breath every six seconds rises through the cloth, which is darker toward the hem.
            const breath = moving ? 0.07 * Math.sin((breathTime / 6) * Math.PI * 2 + my * 0.16) : 0;
            strength = snapStrength(alpha * Math.min(1, 1.3 - 0.8 * (my / TALL) + breath), mx, my);
          }
          ctx.globalAlpha = UNLIT;
          ctx.fillStyle = LAMP.bone;
          if (strength > 0) {
            const reached = risen >= 0.75 * (1 - my / TALL) + 0.25 * lampGrain(mx, my);
            const colours = strength < 1 ? (reached ? fresh : old) : undefined;
            ctx.globalAlpha = Math.min(1, strength * (colours ? 1.6 : 1.02));
            ctx.fillStyle = colours ? hueAt(colours, (mx + my) / 56, moving ? now : 0) : LAMP.bone;
          }
          ctx.fillRect(left + rx * pitch, ry * pitch, cell, cell);
          ctx.globalAlpha = 1;
        }
      }

      // Draw expressive pixel eyes inside the dark hood opening
      const eyeOriginX = startX + 9 + fx;
      const eyeOriginY = startY + 12 + fy;
      for (let side = 0; side < 2; side++) {
        const grid = face.eyes[side]!;
        for (let ey = 0; ey < grid.length; ey++) {
          const row = grid[ey]!;
          for (let ex = 0; ex < row.length; ex++) {
            const ch = row[ex];
            if (ch !== "#" && ch !== "o") continue;
            const gx = eyeOriginX + side * 9 + ex;
            const gy = eyeOriginY + ey;
            if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) continue;
            const x = left + gx * pitch;
            const y = gy * pitch;

            // Subtle lamp haze behind bright eye cell
            ctx.globalAlpha = ch === "#" ? 0.28 : 0.14;
            ctx.fillStyle = eyeHex;
            ctx.fillRect(x - pad * 0.65, y - pad * 0.65, cell + pad * 1.3, cell + pad * 1.3);

            ctx.globalAlpha = ch === "#" ? 1 : 0.5;
            ctx.fillStyle = eyeHex;
            ctx.fillRect(x, y, cell, cell);
            ctx.globalAlpha = 1;
          }
        }
      }
    };

    const follow = (event: PointerEvent) => {
      if (!cachedRect) refreshRect();
      const box = cachedRect;
      if (!box || box.width === 0 || box.height === 0) return;
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height / 2);
      const far = Math.hypot(dx, dy);
      const nx = far < 24 ? 0 : Math.round((dx / far) * 2);
      const ny = far < 24 ? 0 : Math.round((dy / far) * 1.4);
      if (nx === look.x && ny === look.y) return;
      look.x = nx;
      look.y = ny;
      if (!lookFrame) {
        lookFrame = requestAnimationFrame(() => {
          lookFrame = 0;
          draw((performance.now() / 1000) % 6);
        });
      }
    };
    if (moving && watch && state === "ready") {
      window.addEventListener("pointermove", follow, { passive: true });
      window.addEventListener("resize", refreshRect, { passive: true });
    }

    const best = STATE_BEST[state] ?? 0.5;
    draw(best, true);

    // Idle state only needs gentle breath/blink ticks (220ms); active work or hue washes tick crisply at 110ms.
    let beat = 0;
    const baseTickMs = state === "ready" ? 110 : 110;
    const stopLoop = watchLampLoop(
      wrap,
      () => {
        cachedRect = null;
        draw(moving ? (performance.now() / 1000) % 6 : best, true);
      },
      moving ? baseTickMs : undefined,
      () => {
        beat++;
        if (state === "ready" && !dyeing() && beat % 2 !== 0) return;
        draw((performance.now() / 1000) % 6);
      },
    );

    return () => {
      stopLoop();
      if (lookFrame) cancelAnimationFrame(lookFrame);
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("resize", refreshRect);
    };
  }, [state, tone, cols, live, watch, hue.dye]);

  return (
    <div data-slot="hood-wall" role="img" aria-label={label} className={cn("relative size-full overflow-clip rounded-lg bg-(--hood) leading-none", className)} {...rest}>
      {/* Out of the flow: the canvas keeps the shape it was last drawn in, which must not hold the box open. */}
      <div ref={wrapRef} className="absolute inset-0">
        <canvas ref={canvasRef} className="block size-full" />
      </div>
    </div>
  );
}
