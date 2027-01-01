"use client";

import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { CARD_SURFACE } from "../lib/surfaces.js";
import { Truncate } from "./Text.js";

export interface CardProps extends Omit<ComponentProps<"section">, "title"> {
  title?: string;
  /** Said beside the title: a count, a state, a time. */
  note?: ReactNode;
  /** Controls at the end of the title row. */
  actions?: ReactNode;
  /** No edge and no ground of its own, for a panel inside a screen that already draws the lines. */
  flush?: boolean;
}

/**
 * A box with one border, and a title row when you give it a title, a note or controls. Titles, rows and controls
 * all start on the same left edge. Arrange it yourself with `CardHeader`, `CardContent` and `CardFooter`. Do not put a card inside a card.
 */
export function Card({ title, note, actions, flush = false, className, children, ref, ...rest }: CardProps) {
  const titleId = useId();
  return (
    <section
      ref={ref}
      aria-labelledby={title ? titleId : undefined}
      className={cn("@container/panel w-full flex min-w-0 flex-col font-sans text-sm text-foreground", !flush && CARD_SURFACE, className)}
      {...rest}
    >
      {title || note || actions ? (
        <header className="flex h-10 shrink-0 items-center gap-3 border-b border-border px-3">
          {title ? <h2 id={titleId} className="m-0 min-w-0 text-sm font-medium"><Truncate>{title}</Truncate></h2> : null}
          {/* The note gives way before the title does. */}
          {note ? <div className="min-w-0 flex-[1_9_auto] text-xs text-muted-foreground">{typeof note === "string" ? <Truncate>{note}</Truncate> : note}</div> : null}
          {actions ? <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** Props every panel-shaped component shares. */
export type CardFrameProps = Omit<CardProps, "note" | "actions" | "children">;

export function CardHeader({ className, ...rest }: ComponentProps<"div">) {
  return <div data-slot="card-header" className={cn("flex flex-col gap-1 border-b border-border px-3 py-3", className)} {...rest} />;
}

/** One line, cut at the end when it is plain text. */
export function CardTitle({ className, children, ...rest }: ComponentProps<"h3">) {
  return (
    <h3 data-slot="card-title" className={cn("m-0 min-w-0 text-sm font-medium text-foreground", className)} {...rest}>
      {typeof children === "string" ? <Truncate>{children}</Truncate> : children}
    </h3>
  );
}

export function CardDescription({ className, ...rest }: ComponentProps<"p">) {
  return <p data-slot="card-description" className={cn("m-0 text-sm text-muted-foreground", className)} {...rest} />;
}

export function CardContent({ className, ...rest }: ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("p-3", className)} {...rest} />;
}

/** Buttons at the end of a card, on the right. */
export function CardFooter({ className, ...rest }: ComponentProps<"div">) {
  return <div data-slot="card-footer" className={cn("flex flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-3", className)} {...rest} />;
}

/** Internal quiet empty-list note shared by card panels. */
export function CardEmpty({ children }: { children?: ReactNode }) {
  return children ? <p className="m-0 px-3 py-3 text-muted-foreground">{children}</p> : null;
}
