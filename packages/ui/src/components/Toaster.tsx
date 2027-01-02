"use client";

import type { ComponentProps } from "react";
import { Toaster as SonnerToaster, toast } from "sonner";
import { cn } from "../lib/cn.js";
import { Lamp } from "./Lamp.js";
import { Sign } from "./Sign.js";

export { toast };

export interface ToasterProps extends ComponentProps<typeof SonnerToaster> {
  /** "top-bar" is for a page in an `AppShell`: it uses the empty run of the bar, or floats just under it. */
  placement?: "corner" | "top-bar";
}

const TOP_BAR = cn(
  "top-13! right-4! left-4! w-auto!",
  "sm:right-6! sm:left-20! not-supports-[left:anchor(left)]:lg:left-58!",
  "xl:top-[5px]! xl:right-60! xl:left-auto! xl:w-[min(560px,calc(100vw-880px))]!",
  // The same beside a rail that is folded or has another width: it is the anchor. A browser without anchors takes 208px.
  "supports-[left:anchor(left)]:sm:max-xl:left-[calc(anchor(--app-rail_right,3.5rem)+1.5rem)]!",
  "supports-[left:anchor(left)]:xl:w-[min(560px,calc(100vw-672px-anchor-size(--app-rail_width,208px)))]!",
  // Clear of an open dialog.
  "[body:has([data-slot=dialog])_&]:top-2!",
);

/**
 * Short messages about something that just happened, one at a time. Put it once in your app and
 * call `toast()` from anywhere. The title is one line; the description wraps.
 */
export function Toaster({ placement = "corner", className, toastOptions, ...rest }: ToasterProps) {
  const bar = placement === "top-bar";
  return (
    <SonnerToaster
      position="top-right"
      visibleToasts={1}
      className={cn("font-sans!", bar && TOP_BAR, className)}
      icons={{
        success: <Sign name="tick" />,
        error: <Lamp mode="hollow" tone="stop" />,
        warning: <Lamp mode="hollow" tone="wait" />,
        info: <Lamp mode="on" />,
        close: <Sign name="close" />,
      }}
      toastOptions={{
        unstyled: true,
        ...toastOptions,
        classNames: {
          toast: cn(
            // In a desktop app it can lie on the bar that moves the window, which would take every press on it.
            "[-webkit-app-region:no-drag] flex w-full! max-w-full items-start gap-2 rounded-lg border border-border bg-popover shadow-(--lift) px-3 py-2 text-sm leading-5 text-popover-foreground",
            bar && "sm:w-fit! sm:max-xl:left-0! xl:right-0!",
          ),
          icon: "grid h-5 w-4 shrink-0 place-items-center",
          content: "min-w-0 flex-1 wrap-break-word",
          title:
            "truncate font-medium [[data-sonner-toast]:is(:hover,:focus,:focus-within)_&]:whitespace-normal",
          description: "text-muted-foreground",
          actionButton: "order-last h-5 shrink-0 cursor-pointer font-medium underline underline-offset-4",
          cancelButton: "order-last h-5 shrink-0 cursor-pointer text-muted-foreground hover:text-foreground",
          closeButton:
            "order-last grid h-5 w-4 shrink-0 cursor-pointer place-items-center border-0! bg-transparent! text-muted-foreground! hover:text-foreground!",
          ...toastOptions?.classNames,
        },
      }}
      {...rest}
    />
  );
}
