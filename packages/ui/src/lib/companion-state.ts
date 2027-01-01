"use client";

import { useEffect, useRef, useState } from "react";
import type { CloakyState } from "./faces-data.js";

export interface CompanionStateOptions {
  /** How long "done" stays before "ready". Defaults to 6 seconds. */
  doneMs?: number;
  /** A pause in the text shorter than this still counts as writing. Defaults to 1.2 seconds. */
  pauseMs?: number;
}

/**
 * Steadies what a companion shows. Give it what is happening now, and only that. "Done" stays for a
 * moment, and a short pause in the text is still writing. Everything else shows at once.
 */
export function useCompanionState(now: CloakyState, { doneMs = 6_000, pauseMs = 1_200 }: CompanionStateOptions = {}): CloakyState {
  const [shown, setShown] = useState(now);
  const doneAt = useRef(-Infinity);
  useEffect(() => {
    if (now === "done") doneAt.current = performance.now();
    const later = (state: CloakyState, ms: number) => {
      const timer = window.setTimeout(() => setShown(state), ms);
      return () => window.clearTimeout(timer);
    };
    if (now === "done") {
      setShown("done");
      return later("ready", doneMs);
    }
    if (now === "ready" && shown === "done") return later("ready", Math.max(0, doneMs - (performance.now() - doneAt.current)));
    if (shown === "writing" && (now === "thinking" || now === "ready")) return later(now, pauseMs);
    setShown(now);
    // `shown` is read as it was when `now` changed.
  }, [now, doneMs, pauseMs]);
  return shown;
}
