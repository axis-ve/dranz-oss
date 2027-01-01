"use client";

import { useCallback, type Ref, type RefCallback, type RefObject } from "react";

/**
 * One ref for an element that both the part and the app need. Spreading the app's own ref after the part's would
 * take its place, and the part would go on without its element.
 */
export function useBothRefs<T>(own: RefObject<T | null>, given: Ref<T> | undefined): RefCallback<T> {
  return useCallback(
    (element: T) => {
      own.current = element;
      const done = typeof given === "function" ? given(element) : undefined;
      if (given && typeof given === "object") given.current = element;
      return () => {
        own.current = null;
        if (typeof done === "function") done();
        else if (typeof given === "function") given(null);
        else if (given) given.current = null;
      };
    },
    [own, given],
  );
}
