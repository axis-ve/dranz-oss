"use client";

import { useId, type ComponentProps } from "react";
import { cn } from "../lib/cn.js";

export interface MarkProps extends Omit<ComponentProps<"svg">, "width" | "height"> {
  /** Width in pixels. */
  size?: number;
  /** Accessible name. "" when the name stands beside it. */
  label?: string;
}

/**
 * Cloaky's solid geometric mark (viewBox 580x440) with its two 118/290 cuts.
 * Never outlined, tilted, or put in a colour — always solid currentColor.
 */
export function Mark({ size = 18, label = "Cloaky", className, ...rest }: MarkProps) {
  const height = Math.round((size * 440) / 580);
  // Unique per mark: a shared id points at the first one, which may be hidden.
  const maskId = `cloaky-mark-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <svg
      data-slot="mark"
      className={cn("block shrink-0", className)}
      width={size}
      height={height}
      viewBox="0 0 580 440"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      {...rest}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="580" height="440">
          <path fill="#fff" d="M0 0h580v440H0z" />
          <path stroke="#000" strokeWidth="58" d="M306-40L188 250M274 480l118-290" />
        </mask>
      </defs>
      <path
        fill="currentColor"
        mask={`url(#${maskId})`}
        d="M137 0H443A137 160 0 0 0 580 160V280A137 160 0 0 0 443 440H137A137 160 0 0 0 0 280V160A137 160 0 0 0 137 0Z"
      />
    </svg>
  );
}
