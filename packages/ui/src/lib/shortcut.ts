const MODIFIERS: [sign: string, word: string][] = [
  ["⌘", "Ctrl"],
  ["⌃", "Ctrl"],
  ["⌥", "Alt"],
  ["⇧", "Shift"],
];

/** Whether this computer writes shortcuts with ⌘ and ⇧. True on a server, which cannot know. */
export const isMac = () => typeof navigator === "undefined" || /mac|iphone|ipad/i.test(navigator.platform);

/**
 * A shortcut written the Mac way, as this computer writes it: "⌘⇧M" stays, or reads "Ctrl+Shift+M".
 * Text without those signs stays as it is. While rendering, use `useShortcutLabel`, which also
 * agrees with what a server sent.
 */
export function shortcutLabel(shortcut: string, mac = isMac()): string {
  if (mac) return shortcut;
  return shortcut.replace(/[⌘⌃⌥⇧]+\s*/g, (signs) => {
    const words = MODIFIERS.filter(([sign]) => signs.includes(sign)).map(([, word]) => word);
    return `${[...new Set(words)].join("+")}+`;
  });
}
