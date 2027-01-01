"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { CARD_SURFACE, DIVIDED_LIST } from "../lib/surfaces.js";
import { isOtherSite, isSafeLink } from "../lib/urls.js";
import { Button, buttonVariants } from "./Button.js";
import { CommandLine } from "./CommandLine.js";
import { Lamp, LAMP_PRESETS, type LampPreset } from "./Lamp.js";
import { Truncate } from "./Text.js";

export type FlightCheckStatus = "ok" | "warn" | "missing" | "off";

export interface FlightCheckItem {
  id: string;
  label: string;
  status: FlightCheckStatus;
  detail?: string;
  /** What to run to fix this. Shown on one line with its own copy button, so it needs no "copy" action. */
  command?: string;
  version?: string;
  actionLabel?: string;
  actionHref?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  actionVariant?: "default" | "outline" | "ghost";
}

export interface FlightCheckProps extends Omit<ComponentProps<"section">, "children" | "title"> {
  title?: string;
  /** How many are ready, when left out. */
  summary?: string;
  items: FlightCheckItem[];
  /** A button for all of it, such as "Check again". */
  headerAction?: ReactNode;
}

const STATUS_LAMP: Record<FlightCheckStatus, LampPreset & { label: string }> = {
  ok: { ...LAMP_PRESETS.ok, label: "Ready" },
  warn: { ...LAMP_PRESETS.wait, label: "Warning" },
  missing: { ...LAMP_PRESETS.stop, label: "Missing" },
  off: { ...LAMP_PRESETS.off, label: "Off" },
};

/** What the app needs, whether it is there, and how to put right what is not. */
export function FlightCheck({ title, summary, items, headerAction, className, ...rest }: FlightCheckProps) {
  const readyCount = items.filter((i) => i.status === "ok").length;
  const resolvedSummary = summary ?? (items.length > 0 ? `${readyCount} of ${items.length} ready` : undefined);

  return (
    <section className={cn("@container flex w-full min-w-0 flex-col gap-3", className)} data-slot="flight-check" aria-label={title ?? "Checks"} {...rest}>
      {title || resolvedSummary || headerAction ? (
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            {title ? <h3 className="m-0 min-w-0 text-sm font-medium text-foreground"><Truncate>{title}</Truncate></h3> : null}
            {resolvedSummary ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{resolvedSummary}</span> : null}
          </div>
          {headerAction ? <div className="shrink-0">{headerAction}</div> : null}
        </div>
      ) : null}

      <ul className={cn(DIVIDED_LIST, CARD_SURFACE, "min-w-0")}>
        {items.map((item) => {
          const variant = item.actionVariant ?? "outline";
          const href = item.actionHref && isSafeLink(item.actionHref) ? item.actionHref : undefined;
          const external = href ? isOtherSite(href) : false;
          // Nothing to do here, so it takes one line and its detail moves to the end.
          const settled = item.status === "ok" && !item.command && !item.actionLabel;

          return (
            <li
              key={item.id} data-status={item.status}
              className={cn("flex items-center justify-between gap-3 px-3", settled ? "min-h-10 py-1" : "min-h-12 py-2 @max-xl:flex-wrap")}
            >
              <div className="flex min-w-0 flex-1 basis-60 items-start gap-4">
                <span className="inline-flex h-5 shrink-0 items-center"><Lamp {...STATUS_LAMP[item.status]} /></span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  {/* One line: the version drops out before the name is cut */}
                  <div className="flex h-5 min-w-0 flex-wrap items-baseline gap-x-2 overflow-hidden">
                    <Truncate className="max-w-full text-sm font-medium text-foreground">{item.label}</Truncate>
                    {item.version ? <Truncate className="max-w-full text-xs/5 tabular-nums text-muted-foreground">{item.version}</Truncate> : null}
                  </div>
                  {item.detail && !settled ? <p className="m-0 text-xs text-muted-foreground break-words">{item.detail}</p> : null}
                  {item.command ? <CommandLine command={item.command} /> : null}
                </div>
              </div>

              {settled && item.detail ? <Truncate className="max-w-1/2 text-xs text-muted-foreground">{item.detail}</Truncate> : null}
              {item.actionLabel && href ? (
                <a
                  // Without an address it cannot be followed, also not with Enter.
                  {...(item.actionDisabled ? { role: "link" } : { href })} target={external ? "_blank" : undefined} rel={external ? "noreferrer" : undefined} aria-disabled={item.actionDisabled || undefined}
                  className={cn(buttonVariants({ variant, size: "dense" }), "@max-xl:ml-6 aria-disabled:pointer-events-none aria-disabled:opacity-45")}
                >
                  {item.actionLabel}
                </a>
              ) : item.actionLabel && item.onAction ? (
                <Button variant={variant} size="dense" className="@max-xl:ml-6" disabled={item.actionDisabled} onClick={item.onAction}>{item.actionLabel}</Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
