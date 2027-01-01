"use client";

import { useEffect, useRef, useState } from "react";
import copyText from "copy-to-clipboard";

/** How long "Copied" stays before the control reads "Copy" again. */
const SHOWN_MS = 1600;

export type CopyState = "idle" | "copied" | "failed";

/**
 * Copies text and reports how it went for a moment, so the control itself can say so.
 * Falls back to the older browser method on plain http, where `navigator.clipboard` does not exist.
 */
export function useCopy(): { state: CopyState; copy: (text: string) => Promise<boolean> } {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);

  const copy = async (text: string) => {
    const ok = await copyText(text);
    if (mounted.current) {
      window.clearTimeout(timer.current);
      setState(ok ? "copied" : "failed");
      timer.current = window.setTimeout(() => setState("idle"), SHOWN_MS);
    }
    return ok;
  };
  return { state, copy };
}
