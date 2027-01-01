// @vitest-environment jsdom
import "./setup-dom.js";
import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createRef, type ReactElement, type Ref } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as K from "@dranz-oss/ui";

/** Squares drawn so far, on canvases that are 200 by 40. */
let squares = 0;
beforeEach(() => {
  squares = 0;
  const pen = new Proxy({}, { get: (_, name) => (name === "fillRect" ? () => void squares++ : () => {}), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(200);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(40);
  // One paragraph in the middle of the page, so the living ground has margins to draw in.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 400, right: 600, top: 0, bottom: 20, width: 200, height: 20, x: 400, y: 0, toJSON() {} });
});
afterEach(() => vi.restoreAllMocks());

describe("a ref of the app's own", () => {
  const parts: Array<[string, (ref: Ref<never>) => ReactElement, string]> = [
    ["ActivityTrace", (ref) => <K.ActivityTrace ref={ref} activity={[1, 50, 100]} activityMs={1_000} />, "activity-trace"],
    ["CompanionPager", (ref) => <K.CompanionPager ref={ref} lines={["HI"]} state="ready" />, "lamp-line"],
    ["LivingGround", (ref) => <main><p>Text</p><K.LivingGround ref={ref} mood="busy" /></main>, "living-ground"],
  ];
  it.each(parts)("does not stop %s from drawing", async (_, part, slot) => {
    const ref = createRef<HTMLElement>();
    const { unmount } = render(part(ref as Ref<never>));
    expect(ref.current).toBe(document.querySelector(`[data-slot=${slot}]`));
    await waitFor(() => expect(squares).toBeGreaterThan(0));
    unmount();
    expect(ref.current).toBeNull();
  });

  it("does not stop Memory from going to a note, and can be a function that cleans up", async () => {
    const note = (id: string) => ({ id, rootId: id, key: id, value: `Note ${id}`, kind: "fact", scope: "project", status: "active", trustTier: "user_verified", version: 1, anchorFiles: [], redactionCount: 0, quarantineFindings: [] }) as never;
    const seen = vi.spyOn(Element.prototype, "scrollIntoView");
    const cleaned = vi.fn();
    const ref = vi.fn((_: HTMLElement | null) => cleaned);
    const { unmount } = render(<K.Memory ref={ref} items={[note("a"), note("b")]} />);
    await userEvent.click(screen.getByRole("radio", { name: "Note b" }));
    await waitFor(() => expect(seen).toHaveBeenCalled());
    unmount();
    expect([ref.mock.calls.length, cleaned.mock.calls.length]).toEqual([1, 1]);
  });
});

it("draws again when the theme or the look changes on any element around it", async () => {
  render(<div data-testid="part"><K.ActivityTrace activity={[1, 50, 100]} activityMs={1_000} /></div>);
  const part = screen.getByTestId("part");
  for (const change of [() => part.setAttribute("data-theme", "night"), () => part.setAttribute("data-look", "classic"), () => document.body.classList.add("dark"), () => document.documentElement.classList.add("dark")]) {
    squares = 0;
    await act(async () => change());
    await waitFor(() => expect(squares).toBeGreaterThan(0));
  }
  document.body.classList.remove("dark");
  document.documentElement.classList.remove("dark");
});

describe("the living ground", () => {
  const box = (left: number, right: number) => ({ left, right, top: 0, bottom: 20, width: right - left, height: 20, x: left, y: 0, toJSON() {} });

  it("draws in the margins when what holds the text is as wide as the page", async () => {
    // A page fills the window, and only its text and message box are narrow.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return /^(P|TEXTAREA)$/.test(this.tagName) ? box(400, 600) : box(0, window.innerWidth);
    });
    render(<main><div><div data-slot="message-list"><p>Text</p></div><form data-slot="composer"><textarea /></form></div><K.LivingGround mood="busy" /></main>);
    await waitFor(() => expect(squares).toBeGreaterThan(0));
  });
});

describe("the hood", () => {
  /** What is drawn in each picture, by the time it was drawn at. */
  let pictures: Array<{ at: number; drawn: string }> = [];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Path2D", class {});
    pictures = [];
    const pen = {
      fillStyle: "", globalAlpha: 1, globalCompositeOperation: "",
      translate() {}, scale() {}, fill() {},
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
      clearRect: () => void pictures.push({ at: performance.now(), drawn: "" }),
      // A canvas that gets a new size is empty without being cleared.
      fillRect(...at: number[]) { if (!pictures.length) this.clearRect(); pictures.at(-1)!.drawn += `${this.fillStyle} ${this.globalAlpha.toFixed(2)} ${at.map((n) => n.toFixed(1))};`; },
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  /** Lamps of the eyes in a picture. Shut eyes have fewer. */
  const eyes = (drawn: string) => drawn.split(";").filter((lamp) => lamp.includes(" 0.28 ")).length;

  it("shows every blink at rest", async () => {
    render(<K.CompanionPortrait state="ready" />);
    await wait(60_000);
    const open = Math.max(...pictures.map((p) => eyes(p.drawn)));
    const shut = pictures.filter((p, i) => eyes(p.drawn) < open && eyes(pictures[i - 1]?.drawn ?? "") === open);
    // Three blinks in six seconds. The first or last can be cut off.
    expect(shut.length).toBeGreaterThanOrEqual(29);
  });

  it("lets new colours rise smoothly, and finishes them", async () => {
    const { rerender } = render(<K.CompanionPortrait state="ready" hues={["#112233"]} />);
    await wait(2_000);
    pictures = [];
    rerender(<K.CompanionPortrait state="ready" hues={["#445566"]} />);
    await wait(900);
    expect(new Set(pictures.map((p) => p.drawn)).size).toBeGreaterThanOrEqual(16);
    await wait(200);
    expect(pictures.at(-1)!.drawn).not.toContain("#112233");
  });

  it("finishes new colours in the line below it, to the last lamp", async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(900);
    const { rerender } = render(<K.CompanionPager lines={["HI"]} state="ready" hues={["#112233"]} />);
    await wait(2_000);
    rerender(<K.CompanionPager lines={["HI"]} state="ready" hues={["#445566"]} />);
    await wait(1_000);
    expect(pictures.at(-1)!.drawn).not.toContain("#112233");
  });

  it("draws nothing at rest in the line below it", async () => {
    render(<K.CompanionPager lines={["HI"]} state="ready" hues={["#112233"]} />);
    await wait(3_000);
    pictures = [];
    await wait(5_000);
    expect(pictures).toEqual([]);
  });
});
