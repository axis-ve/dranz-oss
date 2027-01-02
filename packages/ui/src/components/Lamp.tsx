import type { ComponentProps, ReactNode } from "react";
import { cva } from "class-variance-authority";
import type { LitTone } from "../lib/faces-data.js";
import { cn } from "../lib/cn.js";

export type LampMode = "on" | "off" | "busy" | "hollow" | "todo";

export interface LampPreset {
  mode: LampMode;
  tone?: LitTone;
}

/** Standard lamp states shared across tables, timelines, queues, and agent lists. */
export const LAMP_PRESETS = {
  ok: { mode: "on", tone: "ok" }, wait: { mode: "on", tone: "wait" }, stop: { mode: "hollow", tone: "stop" },
  busy: { mode: "busy" }, todo: { mode: "todo" }, off: { mode: "off" },
} as const satisfies Record<string, LampPreset>;

export interface LampProps extends Omit<ComponentProps<"span">, "children"> {
  mode?: LampMode;
  tone?: LitTone;
  /** Accessible name. Leave it out when words beside it say the same. */
  label?: string;
}

const lampVariants = cva("inline-block size-2 shrink-0 rounded-(--round)", {
  variants: {
    mode: {
      on: "bg-current forced-colors:bg-[CanvasText]", off: "border border-input/60", hollow: "border-2 border-current", todo: "border border-input",
      busy: "relative motion-safe:animate-[lit-busy_1.2s_steps(1)_infinite] before:absolute before:top-0 before:left-0 before:size-1 before:rounded-(--round) before:bg-current before:forced-colors:bg-[CanvasText] after:absolute after:right-0 after:bottom-0 after:size-1 after:rounded-(--round) after:bg-current after:forced-colors:bg-[CanvasText]",
    },
    tone: { none: "text-foreground", wait: "text-wait", ok: "text-ok", stop: "text-stop" },
  },
});

/**
 * One square cell, 8px. Ink is ready or active, amber waits for someone, red has
 * stopped (hollow), green is finished, an outline is off.
 */
export function Lamp({ mode = "on", tone, label, className, ...rest }: LampProps) {
  return (
    <span
      data-slot="lamp" data-mode={mode} data-tone={tone}
      className={cn(lampVariants({ mode, tone: tone ?? "none" }), className)}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      {...rest}
    />
  );
}

export interface LampStatusProps extends ComponentProps<"span"> {
  mode?: LampMode;
  tone?: LitTone;
  children: ReactNode;
}

/** A lamp and the word that explains it. Only a stop colours the word as well. */
export function LampStatus({ mode = "on", tone, className, children, ...rest }: LampStatusProps) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-muted-foreground", tone === "stop" && "text-stop-ink", className)} {...rest}>
      <Lamp mode={mode} tone={tone} />
      <span>{children}</span>
    </span>
  );
}
