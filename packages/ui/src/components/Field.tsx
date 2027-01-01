"use client";

import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { FieldContext } from "../lib/field-context.js";

export interface FieldProps extends Omit<ComponentProps<"div">, "children" | "id"> {
  label: string;
  /** Help under the control. An error takes its place. */
  hint?: ReactNode;
  /** What is wrong, and how to put it right. */
  error?: string | null;
  /** The control's id. Made for you when left out. */
  controlId?: string;
  /** The control: an `Input`, `Textarea` or `SelectMenu`, or your own with `useFieldControl`. */
  children: ReactNode;
}

/** A label over its control, with a hint or an error under it. It ties them together for screen readers. */
export function Field({ label, hint, error, controlId, className, children, ...rest }: FieldProps) {
  const own = useId();
  const id = controlId ?? own;
  const note = `${id}-note`;
  return (
    <div data-slot="field" className={cn("flex min-w-0 flex-col gap-2", className)} {...rest}>
      <label id={`${id}-label`} htmlFor={id} className="text-xs font-medium text-foreground">
        {label}
      </label>
      <FieldContext
        value={{
          id,
          ...(error || hint ? { "aria-describedby": note } : {}),
          ...(error ? { "aria-invalid": true as const } : {}),
        }}
      >
        {children}
      </FieldContext>
      {error ? (
        <FormError id={note}>{error}</FormError>
      ) : hint ? (
        <p id={note} className="m-0 text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Why a form could not be sent. A screen reader reads it as soon as it appears. */
export function FormError({ className, ...rest }: ComponentProps<"p">) {
  return <p data-slot="form-error" role="alert" className={cn("m-0 text-xs text-stop-ink wrap-anywhere", className)} {...rest} />;
}

/** The buttons at the end of a form, on the right. They wrap on a phone. */
export function FormActions({ className, ...rest }: ComponentProps<"div">) {
  return <div data-slot="form-actions" className={cn("flex flex-wrap justify-end gap-2", className)} {...rest} />;
}
