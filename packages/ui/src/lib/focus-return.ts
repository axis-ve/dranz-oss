"use client";

import { useRef } from "react";

const OVERLAY = "[role=dialog], [role=alertdialog], [role=listbox], [role=menu]";
/** For each open dialog, where focus was before it. */
const cameFrom = new WeakMap<Element, HTMLElement[]>();

/**
 * Where focus is now, and what that depends on: a dialog can be opened from a menu or a command
 * palette that closes at the same moment. Then focus belongs on what opened the menu.
 */
function whereFocusIs(): HTMLElement[] {
  const found: HTMLElement[] = [];
  let at: Element | null = document.activeElement;
  while (at instanceof HTMLElement && at !== document.body && !found.includes(at)) {
    found.push(at);
    const overlay: Element | null = at.closest(OVERLAY);
    if (!overlay) break;
    const before = cameFrom.get(overlay);
    if (before) return [...found, ...before];
    at = overlay.id ? document.querySelector(`[aria-controls="${CSS.escape(overlay.id)}"]`) : null;
  }
  return found;
}

/**
 * Sends focus back to where it was when a dialog closes. Radix does so only for a dialog with its
 * own trigger, and most are opened from elsewhere. Spread the result on the dialog's content.
 */
export function useFocusReturn(on: {
  /** Leave it out for a dialog that only its own trigger opens. */
  open?: boolean;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const from = useRef<HTMLElement[]>([]);
  const wasOpen = useRef(false);
  // Read while rendering: a menu that closes in the same step is gone by the time an effect runs.
  if (on.open && !wasOpen.current && typeof document !== "undefined") from.current = whereFocusIs();
  wasOpen.current = Boolean(on.open);
  return {
    onOpenAutoFocus: (event: Event) => {
      if (!on.open) from.current = whereFocusIs();
      if (event.target instanceof Element) cameFrom.set(event.target, from.current);
      on.onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      on.onCloseAutoFocus?.(event);
      const target = from.current.find((element) => element.isConnected);
      if (event.defaultPrevented || !target) return;
      event.preventDefault();
      target.focus();
    },
  };
}
