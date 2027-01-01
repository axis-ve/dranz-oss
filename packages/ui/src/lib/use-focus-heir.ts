"use client";

import { useCallback, useRef, type RefCallback } from "react";

/**
 * For a piece of a part that comes and goes: put the result on it as its `ref`. When it leaves while it has the focus,
 * the focus goes to what `heir` gives. Without that it falls to the page, and a keyboard starts again at the top.
 */
export function useFocusHeir(heir: () => HTMLElement | null | undefined): RefCallback<HTMLElement> {
  const next = useRef(heir);
  next.current = heir;
  return useCallback((piece: HTMLElement) => {
    return () => {
      if (!piece.contains(document.activeElement)) return;
      // What takes its place is not on the page yet.
      queueMicrotask(() => {
        if (!piece.isConnected) next.current()?.focus();
      });
    };
  }, []);
}
