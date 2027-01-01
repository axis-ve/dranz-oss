import type { ComponentProps, CSSProperties } from "react";
import { cn } from "../lib/cn.js";
import { ANSWER_MOVES, cellsToSvgPath, HAND_MOVES, signRows, WHILE_MOVES, type SignName } from "../lib/signs-data.js";

export type { SignName };

export interface SignProps extends Omit<ComponentProps<"span">, "children"> {
  name: SignName;
  /** Keep moving, for work in progress. */
  live?: boolean;
  /** Move once and stay, as an answer to a press: the tick after "Copy". */
  answer?: boolean;
}

const MOTION = {
  hand: "motion-safe:in-[:is(a,button,summary,[role^=menuitem],[role=option]):is(:hover,:focus-visible)]:animate-[lit-film_var(--pace)_var(--steps)]",
  while: "motion-safe:animate-[lit-film_var(--pace)_var(--steps)_infinite]",
  // It ends on its last frame, and its first one can be blank, so without motion only the last shows.
  answer: "motion-safe:animate-[lit-film_var(--pace)_var(--steps)_both] motion-reduce:translate-x-(--to)",
};

/**
 * A 16px pixel icon. Every one of them moves, in steps: when its button is pointed at or focused, while `live`, or
 * once when it is an `answer`. Decoration only: put the meaning in the text or the `aria-label` beside it.
 */
export function Sign({ name, live = false, answer = false, className, ...rest }: SignProps) {
  const kind = answer && ANSWER_MOVES[name] ? "answer" : live ? "while" : "hand";
  const move = (kind === "answer" && ANSWER_MOVES[name]) || (kind === "while" && WHILE_MOVES[name]) || HAND_MOVES[name];
  const base = signRows(name);
  const frames = move.strip(base);
  const last = frames.length - 1;

  return (
    <span
      data-slot="sign"
      data-sign={name}
      aria-hidden="true"
      className={cn("inline-block size-4 shrink-0 overflow-hidden leading-none", className)}
      {...rest}
    >
      <svg
        className={cn("block h-full max-w-none fill-current [shape-rendering:crispEdges]", MOTION[kind])}
        viewBox={`0 0 ${frames.length * 16} 16`}
        style={
          {
            width: `${frames.length * 100}%`,
            "--to": `${((-100 * last) / frames.length).toFixed(4)}%`,
            "--pace": `${last * move.ms}ms`,
            "--steps": `steps(${last})`,
          } as CSSProperties
        }
      >
        <path d={frames.map((frame, i) => cellsToSvgPath(frame, i)).join("")} />
      </svg>
    </span>
  );
}
