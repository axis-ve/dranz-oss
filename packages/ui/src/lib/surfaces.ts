import type { LitTone } from "./faces-data.js";

/** Shared Tailwind v4 surface classes for popovers, dialogs, cards, tables, option rows, and stretched row buttons. */

export const CARD_SURFACE = "overflow-clip rounded-lg border border-border bg-card";
export const DIVIDED_LIST = "m-0 list-none divide-y divide-border p-0";
export const TABLE_HEAD_ROW = "h-8 border-b border-border text-xs text-muted-foreground";
export const SEARCH_INPUT = "h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground";
/** The one column of an app: what is read, and what is written under it. In a narrow pane a scrollbar takes its room from the margin, so both edges stay in line. */
export const PAGE_COLUMN = "mx-auto w-full max-w-3xl px-4 md:px-6 @max-[50rem]:pr-[calc(1rem-var(--scrollbar,0px))] md:@max-[50rem]:pr-[calc(1.5rem-var(--scrollbar,0px))]";
export const SCREEN_FRAME = "flex min-h-dvh flex-col bg-background font-sans text-sm text-foreground";

/** A field in use: its own edge lights up, with a soft halo around it. The clear outline shows only where a system sets the colours. */
export const FIELD_FOCUS =
  "transition-[color,background-color,border-color,box-shadow] duration-100 ease-out focus-visible:border-ring/75 focus-visible:ring-3 focus-visible:ring-ring/12 focus-visible:outline-transparent";

export const POPOVER_SURFACE =
  "z-125 motion-safe:animate-[lit-open_110ms_var(--unroll)] data-[side=top]:[--from-y:4px] rounded-lg border border-input/60 bg-popover shadow-(--lift) font-sans text-sm text-popover-foreground outline-none";
export const DIALOG_OVERLAY = "fixed inset-0 z-100 bg-black/70";
export const DIALOG_SURFACE =
  "fixed left-1/2 z-101 motion-safe:animate-[lit-open_120ms_var(--unroll)] [--from-y:6px] -translate-x-1/2 overflow-hidden rounded-lg border border-border bg-popover shadow-(--lift) font-sans text-popover-foreground";

/**
 * Something drawn by its fill alone: a lamp that is on, a bar, a line. Where the system sets the colours (high contrast
 * on Windows) every other ground is taken away, so it names the system's colour for text.
 */
export const INK_FILL = "bg-foreground forced-colors:bg-[CanvasText]";
export const TONE_FILL: Record<LitTone | "none", string> = {
  none: INK_FILL,
  wait: "bg-wait forced-colors:bg-[CanvasText]",
  ok: "bg-ok forced-colors:bg-[CanvasText]",
  stop: "bg-stop forced-colors:bg-[CanvasText]",
};
/** What is left of a bar: a soft fill, or an empty box where there are no soft colours. */
export const REST_FILL = "bg-foreground/12 forced-colors:border";

/** For the words of a state. */
export const TONE_INK: Record<LitTone, string> = { wait: "text-wait-ink", ok: "text-ok-ink", stop: "text-stop-ink" };

export const HIGHLIGHT_SURFACE = {
  always:
    "bg-foreground/10 forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none",
  selected:
    "data-[selected=true]:bg-foreground/10 forced-colors:data-[selected=true]:bg-[Highlight] forced-colors:data-[selected=true]:text-[HighlightText] forced-colors:data-[selected=true]:forced-color-adjust-none",
  highlighted:
    "data-highlighted:bg-foreground/10 forced-colors:data-highlighted:bg-[Highlight] forced-colors:data-highlighted:text-[HighlightText] forced-colors:data-highlighted:forced-color-adjust-none",
  ariaSelected:
    "aria-selected:bg-foreground/10 forced-colors:aria-selected:bg-[Highlight] forced-colors:aria-selected:text-[HighlightText] forced-colors:aria-selected:forced-color-adjust-none",
  currentPage:
    "aria-[current=page]:bg-muted forced-colors:aria-[current=page]:bg-[Highlight] forced-colors:aria-[current=page]:text-[HighlightText] forced-colors:aria-[current=page]:forced-color-adjust-none",
} as const;

const INSET_ROW = "mx-(--inset) flex cursor-pointer gap-2 rounded-sm px-[calc(12px-var(--inset,0px))]";
export const OPTION_ROW = `${INSET_ROW} h-8 pointer-coarse:h-10 items-center`;
export const OPTION_ROW_GROW = `${INSET_ROW} min-h-8 pointer-coarse:min-h-10 items-start`;
export const CMDK_ROW = `${OPTION_ROW} ${HIGHLIGHT_SURFACE.selected}`;
export const MENU_ROW = `${OPTION_ROW} outline-none ${HIGHLIGHT_SURFACE.highlighted}`;

/** Stretches a row's title button across the whole row and draws its focus ring on the row's edge. */
export const ROW_STRETCH_BUTTON =
  "min-w-0 cursor-pointer bg-transparent text-left outline-none! after:absolute after:inset-0 focus-visible:after:outline-[1.5px] focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring";

/** A line that can be dragged: thin at rest, thicker under the pointer, in the focus colour from the keyboard. */
export const RESIZE_LINE =
  "group/resize z-2 shrink-0 bg-border outline-none! after:absolute after:bg-transparent after:transition-colors after:duration-150 aria-[orientation=horizontal]:after:-inset-y-px aria-[orientation=horizontal]:after:inset-x-0 aria-[orientation=vertical]:after:inset-y-0 aria-[orientation=vertical]:after:-inset-x-px data-[separator=hover]:after:bg-input data-[separator=active]:after:bg-foreground/60 focus-visible:after:bg-ring forced-colors:data-[separator=active]:after:bg-[Highlight] forced-colors:focus-visible:after:bg-[Highlight]";

/** A small figure under its name, on the companion's glass. */
export const READING = "flex min-w-0 flex-col gap-0.5 px-3 py-2 text-left text-xs text-muted-foreground";
/** The figure itself. One that changes comes on again when it is keyed by its value. */
export const READING_VALUE = "truncate text-sm font-medium text-foreground tabular-nums motion-safe:animate-[lit-on_140ms_ease-out]";
