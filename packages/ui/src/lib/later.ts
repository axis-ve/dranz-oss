import { useEffect, useSyncExternalStore } from "react";

const all = new Set<() => Promise<void>>();
/** `loadEverything` is done, so a server and a browser that both waited for it draw the same. */
let everything = false;

/**
 * Code that a page fetches when something first needs it: Markdown, code colours, the model list. Until it is there
 * `use` gives undefined and the part draws something simpler. If the fetch fails it stays that way, and the next
 * part that needs it tries again.
 */
export function later<T>(load: () => Promise<T>) {
  let value: T | undefined;
  let loading: Promise<void> | undefined;
  const waiting = new Set<() => void>();
  const subscribe = (tell: () => void) => {
    waiting.add(tell);
    return () => void waiting.delete(tell);
  };
  const start = () =>
    (loading ??= load().then(
      (loaded) => {
        value = loaded;
        for (const tell of waiting) tell();
      },
      () => {
        loading = undefined;
      },
    ));
  all.add(start);
  return {
    start,
    use(wanted = true): T | undefined {
      useEffect(() => {
        if (wanted) void start();
      }, [wanted]);
      return useSyncExternalStore(
        subscribe,
        () => value,
        // A page takes over what the server sent, and the server had none of this unless it waited for everything.
        () => (everything ? value : undefined),
      );
    },
  };
}

/**
 * Fetches everything the kit would otherwise fetch on demand: for tests, for an app that must work offline, and for
 * pages made on a server. Then wait for it on both sides, before you render there and before you hydrate here.
 */
export const loadEverything = async (): Promise<void> => {
  await Promise.all([...all].map((start) => start()));
  everything = true;
};
