"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { isMac } from "./shortcut.js";

/** In pixels. Under the smallest width there is no room for a name, so the rail folds to its icons. */
export const RAIL_WIDTH = { folded: 56, min: 176, normal: 208, max: 360 } as const;

/** Tailwind's own `lg`. In rem, as the classes are: with larger text in the browser both turn at another width. */
const ROOMY = "(min-width: 64rem)";
const clamp = (width: number) => Math.round(Math.min(RAIL_WIDTH.max, Math.max(RAIL_WIDTH.min, width)));

export interface RailOptions {
  /** Keeps the width, and whether it is folded, in this browser under this name. */
  storageKey?: string;
  /** Starts with icons only. */
  defaultFolded?: boolean;
  /** Command B on a Mac, Control B elsewhere. Turn it off when your app needs that key. */
  hotkey?: boolean;
}

/** What `useRail` returns. Give it to an `AppShell`, or to the `AppShell…` parts, as `rail`. */
export interface Rail {
  /** Shows icons only, now. */
  folded: boolean;
  setFolded: (folded: boolean) => void;
  toggle: () => void;
  /** Its width when it is open, in pixels. */
  width: number;
  setWidth: (width: number) => void;
  /** Whether it is folded in a window with room for it, and in a smaller one. A small window starts folded and forgets. */
  foldedIn: { roomy: boolean; small: boolean };
  hotkey: boolean;
}

function readKept(key: string): { folded?: boolean; width?: number } {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    if (typeof kept !== "object" || kept === null) return {};
    const { folded, width } = kept as Record<string, unknown>;
    return { ...(typeof folded === "boolean" ? { folded } : {}), ...(typeof width === "number" && Number.isFinite(width) ? { width: clamp(width) } : {}) };
  } catch {
    return {};
  }
}

const watchRoom = (onChange: () => void) => {
  const list = window.matchMedia?.(ROOMY);
  list?.addEventListener("change", onChange);
  return () => list?.removeEventListener("change", onChange);
};
const hasRoom = () => window.matchMedia?.(ROOMY).matches ?? true;

/** Text that has its own Command B: bold. */
const makesBold = (target: EventTarget | null) => target instanceof HTMLElement && target.isContentEditable;

/** The state of a side rail that folds to icons: by its button, by its edge, and with Command B. */
export function useRail({ storageKey, defaultFolded = false, hotkey = true }: RailOptions = {}): Rail {
  const [foldedIn, setFoldedIn] = useState({ roomy: defaultFolded, small: true });
  const [width, setOpenWidth] = useState<number>(RAIL_WIDTH.normal);
  const roomy = useSyncExternalStore(watchRoom, hasRoom, () => true);
  const folded = roomy ? foldedIn.roomy : foldedIn.small;
  const loaded = useRef(false);

  // After the first paint on a server's page, before it in the browser alone.
  useLayoutEffect(() => {
    if (!storageKey) return;
    const kept = readKept(storageKey);
    if (kept.folded !== undefined) setFoldedIn((now) => ({ ...now, roomy: kept.folded! }));
    if (kept.width !== undefined) setOpenWidth(kept.width);
  }, [storageKey]);

  useEffect(() => {
    // The first run still has the values from before the kept ones.
    if (!loaded.current) return void (loaded.current = true);
    if (!storageKey) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ folded: foldedIn.roomy, width }));
    } catch {
      // A private window may refuse. It then lasts until the page closes.
    }
  }, [storageKey, foldedIn.roomy, width]);

  const setFolded = useCallback((next: boolean) => setFoldedIn((now) => (hasRoom() ? { ...now, roomy: next } : { ...now, small: next })), []);
  const toggle = useCallback(() => setFoldedIn((now) => (hasRoom() ? { ...now, roomy: !now.roomy } : { ...now, small: !now.small })), []);
  const setWidth = useCallback((next: number) => setOpenWidth(clamp(next)), []);

  return { folded, setFolded, toggle, width, setWidth, foldedIn, hotkey };
}

/** Listens for the key while the shell is on the page. */
export function useRailKey({ hotkey, toggle }: Pick<Rail, "hotkey" | "toggle">, on = true): void {
  useEffect(() => {
    if (!hotkey || !on) return;
    const onKey = (event: KeyboardEvent) => {
      const { metaKey, ctrlKey, altKey, shiftKey } = event;
      if (event.key.toLowerCase() !== "b" || altKey || shiftKey || (isMac() ? !metaKey || ctrlKey : !ctrlKey || metaKey)) return;
      if (event.defaultPrevented || event.repeat || event.isComposing || makesBold(event.target)) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey, toggle, on]);
}
