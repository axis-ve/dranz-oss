"use client";

import { useEffect, useState } from "react";
import { useHydrated } from "./use-hydrated.js";

/**
 * The time now, renewed every `everyMs` so that waiting times count up. A `fixed` time stands still and runs no timer:
 * give one for what is over. Undefined on a server and while its page is taken over, because the server's time is not
 * the reader's.
 */
export function useNow(everyMs: number, fixed: number): number;
export function useNow(everyMs: number, fixed?: number): number | undefined;
export function useNow(everyMs: number, fixed?: number): number | undefined {
  const hydrated = useHydrated();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    // It may have stood still for long. Then the first tick would come too late.
    setNow((last) => (Date.now() - last > everyMs ? Date.now() : last));
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs, fixed]);
  return fixed ?? (hydrated ? now : undefined);
}
