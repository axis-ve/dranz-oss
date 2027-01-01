"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { Button } from "./Button.js";
import { Lamp } from "./Lamp.js";

export interface NoticeProps extends ComponentProps<"div"> {
  /** "wait" needs a decision, "stop" is a failure and is read out at once, "info" is only a fact. */
  tone?: "info" | "wait" | "stop";
  /** A dense `Button` that settles it. */
  action?: ReactNode;
  /** Shows a close button. */
  onDismiss?: () => void;
}

/** One message that belongs to the page around it. It is shown in full, on as many lines as it takes. */
export function Notice({ tone = "info", action, onDismiss, className, children, ...rest }: NoticeProps) {
  return (
    <div
      data-slot="notice" role={tone === "stop" ? "alert" : "status"}
      className={cn("flex w-full min-w-0 items-center gap-3 min-h-10 py-1 pr-2 pl-3 text-sm text-foreground", CARD_SURFACE, tone === "stop" && "border-stop/40 text-stop-ink", className)}
      {...rest}
    >
      {tone === "info" ? null : <Lamp mode="on" tone={tone} />}
      <div className="min-w-0 flex-1 py-1 wrap-anywhere">{children}</div>
      {action}
      {onDismiss ? <Button variant="ghost" size="dense" iconOnly sign="close" aria-label="Dismiss" onClick={onDismiss} /> : null}
    </div>
  );
}

export interface EmptyStateProps extends Omit<ComponentProps<"div">, "title"> {
  /** What is missing. Leave it out for one quiet line inside a list. */
  title?: string;
  /** What to do about it. */
  actions?: ReactNode;
}

/** Stands where a list would be when there is nothing in it. */
export function EmptyState({ title, actions, className, children, ...rest }: EmptyStateProps) {
  return (
    <div data-slot="empty-state" className={cn("flex flex-col items-start gap-3 px-3 py-3 text-sm text-muted-foreground", className)} {...rest}>
      <div className="flex max-w-[60ch] flex-col gap-1">
        {title ? <p className="m-0 font-medium text-foreground">{title}</p> : null}
        {children}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
