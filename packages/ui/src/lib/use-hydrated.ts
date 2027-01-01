"use client";

import { useSyncExternalStore } from "react";

const never = () => () => {};

/**
 * False on a server and while a page takes over what the server sent, true from then on. Neither knows the reader's
 * clock or time zone, so what depends on those waits for this and is then right.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(never, () => true, () => false);
}

/** The zone to write times in: the one asked for, else the reader's own. Until the page knows that, it is UTC. */
export function useTimeZone(asked?: string): string | undefined {
  const hydrated = useHydrated();
  return asked ?? (hydrated ? undefined : "UTC");
}
