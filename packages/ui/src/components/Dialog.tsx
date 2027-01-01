"use client";

import type { ComponentProps, ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { cn } from "../lib/cn.js";
import { useFocusReturn } from "../lib/focus-return.js";
import { DIALOG_OVERLAY, DIALOG_SURFACE } from "../lib/surfaces.js";
import { useAsyncAction } from "../lib/use-async-action.js";
import { Button } from "./Button.js";
import { FormActions, FormError } from "./Field.js";

export interface DialogProps extends Omit<ComponentProps<typeof DialogPrimitive.Content>, "title"> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A button that opens it. Leave it out when you hold `open` yourself. */
  trigger?: ReactNode;
  title: string;
  description?: string;
  /** Width in pixels on a wide screen. */
  maxWidth?: number;
}

/** A window over the page. Focus moves in, stays in, and goes back to where it was. Escape closes it. */
export function Dialog({
  open, defaultOpen, onOpenChange, trigger, title, description, maxWidth = 540,
  className, style, children, onOpenAutoFocus, onCloseAutoFocus, ...rest
}: DialogProps) {
  const focus = useFocusReturn({ open, onOpenAutoFocus, onCloseAutoFocus });
  return (
    <DialogPrimitive.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={DIALOG_OVERLAY} />
        <DialogPrimitive.Content
          data-slot="dialog"
          className={cn(DIALOG_SURFACE, "top-1/2 flex max-h-[calc(100dvh-64px)] -translate-y-1/2 flex-col focus-visible:outline-none sm:max-h-[calc(100dvh-144px)]", className)}
          style={{ width: `min(${maxWidth}px, calc(100vw - 32px))`, ...style }}
          {...(description ? {} : { "aria-describedby": undefined })}
          {...focus} {...rest}
        >
          <div className="border-b border-border py-3 pr-12 pl-3 sm:pl-4">
            <DialogPrimitive.Title className="m-0 py-1 text-sm leading-6 font-semibold text-foreground wrap-anywhere">{title}</DialogPrimitive.Title>
            {description ? <DialogPrimitive.Description className="m-0 pb-1 text-sm leading-5 text-muted-foreground wrap-anywhere">{description}</DialogPrimitive.Description> : null}
          </div>
          <div className="flex flex-col gap-4 overflow-y-auto p-3 sm:p-4">{children}</div>
          {/* Last in the DOM, so the first field gets focus when the dialog opens. */}
          <DialogPrimitive.Close asChild>
            <Button variant="ghost" size="dense" iconOnly sign="close" aria-label="Close" className="absolute top-3 right-1.5 sm:right-2.5" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface ConfirmDialogProps extends Omit<DialogProps, "children" | "description"> {
  /** What will happen, and whether it can be undone. */
  description: string;
  /** Says the act itself: "Delete branch", not "OK". */
  confirmLabel: string;
  cancelLabel?: string;
  /** For an act that removes something. */
  destructive?: boolean;
  /** Does it. Return a promise and the dialog waits for it, then closes. If it fails, it stays open with the error. */
  onConfirm: () => unknown;
}

/** Asks before something that matters. Cancel has the focus, so a stray Enter does no harm. */
export function ConfirmDialog({
  open, defaultOpen = false, onOpenChange, description, confirmLabel, cancelLabel = "Cancel",
  destructive = false, onConfirm, maxWidth = 440, ...rest
}: ConfirmDialogProps) {
  const [shown, setShown] = useControllableState({ prop: open, defaultProp: defaultOpen, onChange: onOpenChange });
  const { busy, error, clearError, run } = useAsyncAction();
  const change = (next: boolean) => { clearError(); setShown(next); };
  const confirm = () => run(async () => { await onConfirm(); change(false); });

  return (
    <Dialog
      role="alertdialog" open={shown}
      // It cannot be put away while the act is under way: its result would have nowhere to show.
      onOpenChange={(next) => { if (next || !busy) change(next); }}
      description={description} maxWidth={maxWidth} {...rest}
    >
      {error ? <FormError>{error}</FormError> : null}
      <FormActions>
        <Button variant="outline" disabled={busy} onClick={() => change(false)}>{cancelLabel}</Button>
        <Button variant={destructive ? "destructive" : "default"} disabled={busy} aria-busy={busy || undefined} onClick={() => void confirm()}>{confirmLabel}</Button>
      </FormActions>
    </Dialog>
  );
}
