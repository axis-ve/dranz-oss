"use client";

import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { useFieldControl } from "../lib/field-context.js";
import { FIELD_FOCUS } from "../lib/surfaces.js";

const LOOK = cn(
  "w-full min-w-0 rounded-md border border-border bg-card px-3 font-sans text-sm text-foreground",
  "placeholder:text-muted-foreground hover:border-input",
  FIELD_FOCUS,
  "disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-destructive",
);

/** The browser's own button stands at the front of a file field, as tall as the field. */
const FILE = cn(
  "cursor-pointer overflow-hidden pl-0 leading-[calc(var(--control)-2px)] text-muted-foreground",
  "file:mr-3 file:h-full file:cursor-pointer file:border-0 file:border-r file:border-solid file:border-border file:bg-secondary file:px-3 file:font-sans file:text-sm file:font-medium file:text-foreground",
);

export type InputProps = ComponentProps<"input">;

/** One line of text, 32px high. Inside a `Field` it takes its label, hint and error by itself. */
export function Input({ className, type = "text", ...rest }: InputProps) {
  return <input data-slot="input" data-zoom="off" type={type} className={cn("flex h-(--control)", LOOK, type === "file" && FILE, className)} {...useFieldControl()} {...rest} />;
}

export type TextareaProps = ComponentProps<"textarea">;

/** Several lines of text. It grows with what is written, from `rows` up to its `max-h-*` class. A browser that cannot do that scrolls instead. */
export function Textarea({ className, rows = 3, style, ...rest }: TextareaProps) {
  return (
    <textarea
      data-slot="textarea"
      data-zoom="off"
      rows={rows}
      className={cn("block max-h-72 resize-none field-sizing-content py-2 leading-5", LOOK, className)}
      // A field that sizes to its content ignores `rows`: this keeps them as the least it shows.
      style={{ minHeight: `calc(${rows} * 1.25rem + 1rem + 2px)`, ...style }}
      {...useFieldControl()}
      {...rest}
    />
  );
}
