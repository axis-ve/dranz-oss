import { vi } from "vitest";

/** jsdom has no layout. This gives a message list one: a box of 300 px, 100 px for each message, and `newest` for the last. */
export function fakeLayout(newest = 100) {
  const px = (value: string) => Number.parseFloat(value) || 0;
  const rows = (scroller: Element) => [...scroller.querySelectorAll("[data-item]")];
  const inner = (scroller: Element) => scroller.querySelector<HTMLElement>("[data-testid=virtuoso-item-list]")?.style;
  const height = (element: Element): number => {
    if (element.matches("[data-virtuoso-scroller], [data-viewport-type]")) return 300;
    if (element.matches("[data-testid=virtuoso-item-list]")) return (rows(element).length - 1) * 100 + px((element as HTMLElement).style.paddingTop) + px((element as HTMLElement).style.paddingBottom);
    const row = element.matches("[data-item]") ? element : element.querySelector("[data-item]");
    if (!row) return 0;
    return row === rows(row.closest("[data-virtuoso-scroller]")!).at(-1) ? newest : 100;
  };
  const top = (element: Element): number => {
    const scroller = element.closest("[data-virtuoso-scroller]");
    const row = scroller && element.closest("[data-item]");
    if (!scroller || !row) return 0;
    const all = rows(scroller);
    const last = row === all.at(-1) ? px(inner(scroller)?.paddingBottom ?? "") : 0;
    return px(inner(scroller)?.paddingTop ?? "") + all.indexOf(row) * 100 + last - scroller.scrollTop;
  };
  for (const name of ["offsetHeight", "clientHeight"] as const) {
    vi.spyOn(name === "clientHeight" ? Element.prototype : HTMLElement.prototype, name as never, "get").mockImplementation(function (this: Element) {
      return height(this);
    } as never);
  }
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    const style = inner(this);
    return (rows(this).length - 1) * 100 + newest + px(style?.paddingTop ?? "") + px(style?.paddingBottom ?? "");
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [y, h] = [top(this), height(this)];
    return { x: 0, y, top: y, left: 0, right: 400, bottom: y + h, width: 400, height: h, toJSON() {} };
  });
  const tops = new WeakMap<Element, number>();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return tops.get(this) ?? 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, to: number) {
    const next = Math.max(0, Math.min(to, this.scrollHeight - 300));
    if (next === this.scrollTop) return;
    tops.set(this, next);
    setTimeout(() => this.dispatchEvent(new Event("scroll")));
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: Element) {
    return this.parentElement;
  } as never);
  Element.prototype.scrollTo = function (this: Element, to: ScrollToOptions) {
    if (to.top !== undefined) this.scrollTop = to.top;
  } as never;
  Element.prototype.scrollBy = function (this: Element, by: ScrollToOptions) {
    this.scrollTop += by.top ?? 0;
  } as never;
  const observers = new Set<{ tell: ResizeObserverCallback; sizes: Map<Element, number> }>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      sizes = new Map<Element, number>();
      constructor(readonly tell: ResizeObserverCallback) {
        observers.add(this);
      }
      observe(element: Element) {
        this.sizes.set(element, -1);
      }
      unobserve(element: Element) {
        this.sizes.delete(element);
      }
      disconnect() {
        this.sizes.clear();
      }
    },
  );
  const timer = setInterval(() => {
    for (const { sizes, tell } of observers) {
      const changed = [...sizes].filter(([element, size]) => element.isConnected && height(element) !== size).map(([element]) => element);
      for (const element of changed) sizes.set(element, height(element));
      if (changed.length > 0) tell(changed.map((target) => ({ target }) as unknown as ResizeObserverEntry), null as never);
    }
  }, 5);
  return () => {
    clearInterval(timer);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
}
