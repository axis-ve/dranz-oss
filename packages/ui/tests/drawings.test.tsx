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
