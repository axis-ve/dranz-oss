"use client";

import { createContext, use, useSyncExternalStore } from "react";
import { isMac, shortcutLabel } from "./shortcut.js";

/**
 * Sets how the parts inside write shortcuts, for an app that knows better than the browser:
 * `<ShortcutKeys value="other">` for Windows and Linux. Left out, they ask the browser.
 */
export const ShortcutKeys = createContext<"mac" | "other" | null>(null);

const never = () => () => {};

/** Returns `shortcutLabel` for this computer. A server writes the Mac way, and the page changes it once it runs. */
export function useShortcutLabel(): (shortcut: string) => string {
  const chosen = use(ShortcutKeys);
  const found = useSyncExternalStore(never, isMac, () => true);
  const mac = chosen === null ? found : chosen === "mac";
  return (shortcut) => shortcutLabel(shortcut, mac);
}
