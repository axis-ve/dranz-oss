import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/cn.js";
import { Truncate } from "./Text.js";

export const badgeVariants = cva(
  "inline-flex max-w-full shrink-0 rounded-sm items-center h-5 gap-1 border px-2 text-xs font-medium whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-border bg-secondary text-secondary-foreground",
        outline: "border-border bg-transparent text-muted-foreground",
        ok: "border-ok/35 bg-transparent text-ok-ink",
        wait: "border-wait/35 bg-transparent text-wait-ink",
        destructive: "border-destructive/35 bg-transparent text-stop-ink",
      },
    },
    defaultVariants: {
      variant: "outline",
    },
  },
);

export type BadgeProps = ComponentProps<"span"> & VariantProps<typeof badgeVariants>;

/** One or two words about the thing beside it. "ok", "wait" and "destructive" are for live state. */
export function Badge({ className, variant, children, ...rest }: BadgeProps) {
  return (
    <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...rest}>
      {typeof children === "string" ? <Truncate>{children}</Truncate> : children}
    </span>
  );
}
