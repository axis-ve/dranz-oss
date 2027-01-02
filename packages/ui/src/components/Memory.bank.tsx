"use client";

import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import * as ToggleGroup from "@radix-ui/react-toggle-group";
import type { MemoryRecord } from "@dranz-oss/protocol";
import { cn } from "../lib/cn.js";
import { lampGrain, UNLIT } from "../lib/lamps.js";
import { isPast, memoryBits, memoryLight, memoryStanding, type MemoryAnchorStatus, type MemoryLight } from "../lib/memory-words.js";
import { CELL, PITCH } from "../lib/pixel-canvas.js";
import { usePixelCanvas, type PixelView } from "../lib/use-pixel-canvas.js";

/** Four lamps across: the size of a `Sign`. */
const MARK = PITCH * 4;
const lampAt = (i: number) => `M${(i % 4) * PITCH} ${Math.floor(i / 4) * PITCH}h${CELL}v${CELL}h-${CELL}z`;
const ALL_LAMPS = Array.from({ length: 16 }, (_, i) => lampAt(i)).join("");

const INK: Record<MemoryLight, string> = { on: "text-foreground", half: "text-foreground/55", wait: "text-wait", stop: "text-stop", past: "text-foreground/25" };

export interface MemoryMarkProps extends Omit<ComponentProps<"span">, "children"> {
  memory: MemoryRecord;
  anchor?: MemoryAnchorStatus;
  /** Another note says something else, and a person has to choose. */
  disputed?: boolean;
}

/**
 * A note's own pattern of sixteen lamps, as big as a `Sign`. It stays the same through every version of the note, so
 * the one on the wall and the one in the list are known to be the same. Decoration only: the words beside it say more.
 */
export function MemoryMark({ memory, anchor, disputed, className, ...rest }: MemoryMarkProps) {
  return (
    <span data-slot="memory-mark" aria-hidden className={cn("inline-flex size-4 shrink-0", INK[memoryLight(memory, anchor, disputed)], className)} {...rest}>
      <svg viewBox={`0 0 ${MARK} ${MARK}`} className="block size-full fill-current [shape-rendering:crispEdges]">
        <path d={ALL_LAMPS} opacity={0.14} />
        <path d={memoryBits(memory.rootId).map(lampAt).join("")} />
      </svg>
    </span>
  );
}

/** A note takes six lamps each way: its mark, and one lamp of room on both sides. */
const SLOT = PITCH * 6;
const EDGE = PITCH * 2;
/** One object for every render, so nothing is drawn again without a reason. */
const NONE: Record<string, MemoryAnchorStatus> = {};
/** How long the lamps take to come on after a question. */
const LIGHT_MS = 360;

export interface MemoryBankProps extends Omit<ComponentProps<"div">, "children" | "onSelect" | "dir"> {
  items: MemoryRecord[];
  staleById?: Record<string, MemoryAnchorStatus>;
  /** By note id, from 0 to 1: how well each one fits what was asked. The rest go dark. */
  scoreById?: Record<string, number>;
  /** Notes that another one contradicts. */
  disputedIds?: ReadonlySet<string>;
  selectedId?: string | null;
  /** Null when the chosen one is pressed again. */
  onSelect?: (id: string | null) => void;
}

/**
 * Every note on a wall of lamps. Bright is confirmed, half light comes from a model, amber needs a look and red is
 * blocked. Ask something, and those that fit light up. Press one to go to it.
 */
export function MemoryBank({ items, staleById = NONE, scoreById, disputedIds, selectedId, onSelect, className, ...rest }: MemoryBankProps) {
  const wall = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const asked = useRef(0);
  const [lighting, setLighting] = useState(false);

  useEffect(() => {
    if (!scoreById || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    asked.current = performance.now();
    setLighting(true);
    const done = window.setTimeout(() => setLighting(false), LIGHT_MS);
    return () => window.clearTimeout(done);
  }, [scoreById]);

  const draw = useCallback(
    ({ ctx, w, h, ink, wait, stop }: PixelView, now: number) => {
      const lamp = (x: number, y: number, color: string, alpha: number) => {
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(x * PITCH, y * PITCH, CELL, CELL);
      };
      for (let y = 0; y * PITCH < h; y++) for (let x = 0; x * PITCH < w; x++) lamp(x, y, ink, UNLIT);
      const across = Math.max(1, Math.floor((w - EDGE * 2) / SLOT));
      const lit = lighting ? (now - asked.current) / LIGHT_MS : 1;
      items.forEach((memory, i) => {
        const [left, top] = [(EDGE + (i % across) * SLOT) / PITCH + 1, (EDGE + Math.floor(i / across) * SLOT) / PITCH + 1];
        const light = memoryLight(memory, staleById[memory.id], disputedIds?.has(memory.id));
        const color = light === "wait" ? wait : light === "stop" ? stop : ink;
        const score = scoreById?.[memory.id];
        const alpha = !scoreById ? (light === "half" ? 0.55 : light === "past" ? 0.25 : 1) : score === undefined ? 0.2 : 0.5 + 0.5 * score;
        for (const bit of memoryBits(memory.rootId)) {
          const [x, y] = [left + (bit % 4), top + Math.floor(bit / 4)];
          lamp(x, y, color, score !== undefined && lampGrain(x, y) > lit ? 0.2 : alpha);
        }
      });
    },
    [items, staleById, disputedIds, scoreById, lighting],
  );
  usePixelCanvas(wall, canvas, draw, lighting ? 40 : undefined);

  return (
    <div data-slot="memory-bank" data-theme="night" className={cn("max-h-40 w-full min-w-0 overflow-y-auto forced-color-adjust-none bg-(--hood) [scrollbar-width:none]", className)} {...rest}>
      {/* The lamps are counted in pixels, so what is pressed over them is too. In rem it would move away from its note with larger text. */}
      <div ref={wall} className="relative min-h-16" style={{ padding: EDGE }}>
        <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
        <ToggleGroup.Root
          type="single" aria-label="Every note" value={selectedId ?? ""} onValueChange={(id) => onSelect?.(id || null)} disabled={!onSelect}
          className="relative grid" style={{ gridTemplateColumns: `repeat(auto-fill, ${SLOT}px)`, gridAutoRows: SLOT }}
        >
          {items.map((memory) => {
            const standing = memoryStanding(memory, staleById[memory.id]);
            const light = memoryLight(memory, staleById[memory.id], disputedIds?.has(memory.id));
            const word = light === "on" || isPast(memory) ? "" : disputedIds?.has(memory.id) && light === "wait" ? "In conflict" : standing.label;
            return (
              <ToggleGroup.Item
                key={memory.id} value={memory.id} data-light={light} title={memory.value} aria-label={word ? `${memory.value} ${word}.` : memory.value}
                className="min-w-0 cursor-pointer rounded-sm hover:bg-foreground/12 focus-visible:-outline-offset-2 disabled:cursor-default data-[state=on]:bg-foreground/12 data-[state=on]:inset-ring data-[state=on]:inset-ring-foreground/60"
              />
            );
          })}
        </ToggleGroup.Root>
      </div>
    </div>
  );
}
