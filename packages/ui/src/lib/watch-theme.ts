/**
 * Calls back when the theme or the look around an element changes. Either can be set on any element above it, and what
 * is drawn on a canvas does not follow by itself. Gives a function that stops.
 */
export function watchTheme(element: Element, onChange: () => void): () => void {
  const watcher = new MutationObserver(onChange);
  for (let at: Element | null = element; at; at = at.parentElement) watcher.observe(at, { attributes: true, attributeFilter: ["class", "data-theme", "data-look"] });
  return () => watcher.disconnect();
}
