"use client";

import { useCopy } from "../lib/use-copy.js";
import { Button, type ButtonProps } from "./Button.js";

export interface CopyButtonProps extends Omit<ButtonProps, "asChild" | "sign" | "signLive" | "children" | "onClick" | "value"> {
  /** What goes on the clipboard. Give a function when it is only worth working out on a press. */
  value: string | (() => string);
  /** The button's words. With `iconOnly` they are its accessible name. */
  label?: string;
  /** Called after the text is on the clipboard. */
  onCopied?: (value: string) => void;
}

/** Copies `value`, then says "Copied" or "Could not copy" in its own place for a moment. */
export function CopyButton({
  value,
  label = "Copy",
  onCopied,
  iconOnly,
  variant = "ghost",
  size = "dense",
  ...rest
}: CopyButtonProps) {
  const { state, copy } = useCopy();
  const words = state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : label;
  return (
    <Button
      variant={variant}
      size={size}
      iconOnly={iconOnly}
      sign={state === "copied" ? "tick" : state === "failed" ? "close" : "copy"}
      aria-label={iconOnly ? words : undefined}
      onClick={() => {
        const text = typeof value === "function" ? value() : value;
        void copy(text).then((ok) => ok && onCopied?.(text));
      }}
      {...rest}
    >
      {iconOnly ? null : words}
    </Button>
  );
}
