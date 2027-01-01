import { cleanup } from "@testing-library/react";
import { afterEach, beforeAll } from "vitest";
import { loadEverything } from "@dranz-oss/ui";

/** What Radix, cmdk and the message list ask of a browser and jsdom does not have. */
beforeAll(() => {
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollBy ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  // jsdom has no canvas. The parts that draw on one skip drawing without a context.
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never;
  document.execCommand ??= () => false;
});
afterEach(cleanup);
/** What a page fetches on demand is there from the start, so a test sees the finished part. */
beforeAll(loadEverything);
