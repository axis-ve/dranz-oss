import type { ComponentProps } from "react";
import { Slot, Slottable } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/cn.js";
import { Sign, type SignName } from "./Sign.js";

const OFF = "disabled:opacity-45 aria-disabled:opacity-45";
// A solid button that can't be pressed loses its fill. Faded, it would still be the heaviest thing there.
const OFF_SOLID =
  "disabled:bg-foreground/10 disabled:text-muted-foreground aria-disabled:bg-foreground/10 aria-disabled:text-muted-foreground forced-colors:disabled:text-[GrayText]";

export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer rounded-md select-none items-center justify-center gap-2 whitespace-nowrap font-sans text-sm font-medium transition-colors disabled:pointer-events-none aria-disabled:pointer-events-none forced-colors:border forced-colors:aria-pressed:bg-[Highlight] forced-colors:aria-pressed:text-[HighlightText] forced-colors:aria-pressed:forced-color-adjust-none",
  {
    variants: {
      variant: {
        default: `bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80 ${OFF_SOLID}`,
        outline: `border border-border bg-transparent text-foreground hover:border-input hover:bg-foreground/5 active:bg-foreground/10 aria-pressed:border-input aria-pressed:bg-foreground/10 ${OFF}`,
        secondary: `bg-muted text-foreground hover:bg-foreground/15 active:bg-foreground/20 aria-pressed:bg-foreground/20 ${OFF}`,
        ghost: `bg-transparent text-muted-foreground hover:bg-foreground/5 hover:text-foreground active:bg-foreground/10 aria-pressed:bg-foreground/10 aria-pressed:text-foreground ${OFF}`,
        destructive: `bg-destructive text-destructive-foreground hover:bg-destructive/90 active:bg-destructive/80 ${OFF_SOLID}`,
      },
      size: { default: "h-(--control-compact) px-2", lg: "h-(--control) px-3", dense: "h-(--control-compact) px-2" },
      iconOnly: { true: "p-0", false: "" },
      flush: { start: "", end: "" },
    },
    compoundVariants: [
      { flush: "start", iconOnly: false, size: ["default", "dense"], className: "-ml-2" },
      { flush: "start", iconOnly: false, size: "lg", className: "-ml-3" },
      { flush: "end", iconOnly: false, size: ["default", "dense"], className: "-mr-2" },
      { flush: "end", iconOnly: false, size: "lg", className: "-mr-3" },
      // Half of what is left beside a 16px icon (6px on 28px controls, 8px on 32px controls).
      { flush: "start", iconOnly: true, size: ["default", "dense"], className: "-ml-1.5" }, // scale-ok: optical
      { flush: "end", iconOnly: true, size: ["default", "dense"], className: "-mr-1.5" }, // scale-ok: optical
      { flush: "start", iconOnly: true, size: "lg", className: "-ml-2" },
      { flush: "end", iconOnly: true, size: "lg", className: "-mr-2" },
      { size: ["default", "dense"], iconOnly: true, className: "size-(--control-compact)" },
      { size: "lg", iconOnly: true, className: "size-(--control)" },
    ],
    defaultVariants: { variant: "default", size: "default", iconOnly: false },
  },
);

export interface ButtonProps extends ComponentProps<"button">, VariantProps<typeof buttonVariants> {
  /** Render the child element (a link, say) with the button's look. */
  asChild?: boolean;
  /** For a ghost button at the edge of a row: its words or icon end where the row's text ends. */
  flush?: "start" | "end";
  /** A pixel icon before the text. */
  sign?: SignName;
  /** Keep the icon moving, for work in progress. */
  signLive?: boolean;
}

/** `iconOnly` buttons have no visible words, so give them an `aria-label`. */
export function Button({ variant, size, iconOnly = false, asChild = false, flush, sign, signLive, className, type = "button", children, ...rest }: ButtonProps) {
  const Root = asChild ? Slot : "button";
  return (
    <Root
      data-slot="button"
      // A sign carries its own air, so the side it sits on needs one step less.
      className={cn(buttonVariants({ variant, size, iconOnly, flush }), sign && !iconOnly && (flush === "start" ? "-ml-2 pl-2" : "pl-2"), className)}
      {...(asChild ? {} : { type })}
      {...rest}
    >
      {sign ? <Sign name={sign} live={signLive} /> : null}
      <Slottable>{children}</Slottable>
    </Root>
  );
}
