// @vitest-environment jsdom
import "./setup-dom.js";
import { act, render } from "@testing-library/react";
import axe from "axe-core";
import { VirtuosoMockContext } from "react-virtuoso";
import { describe, expect, it } from "vitest";
import { CATALOG, SCREENS } from "../gallery/catalog.js";

describe("accessibility", () => {
  // Colour contrast needs a real page: see contrast.test.ts for the tokens.
  it.each([...CATALOG, ...SCREENS].map((example) => [example.name, example] as const))("%s has no axe violations", async (_, example) => {
    render(
      <VirtuosoMockContext value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <main>{example.node}</main>
      </VirtuosoMockContext>,
    );
    await act(async () => {});
    // Rules about a whole page are off, as is one that needs the stylesheet: a shell's rail and tabs never show together.
    const { violations } = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false }, "heading-order": { enabled: false }, "page-has-heading-one": { enabled: false }, "landmark-main-is-top-level": { enabled: false }, "landmark-no-duplicate-main": { enabled: false }, "landmark-unique": { enabled: false } },
    });
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`)).toEqual([]);
  });

  // Windows high contrast takes every ground away. What is drawn by its fill alone then needs the system's own colour.
  it("keeps every lamp, bar and line that is only a fill where the system sets the colours", () => {
    const { container } = render(<VirtuosoMockContext value={{ viewportHeight: 4000, itemHeight: 100 }}>{CATALOG.filter((example) => !example.overlay).map((example, i) => <div key={i} data-part={example.name}>{example.node}</div>)}</VirtuosoMockContext>);
    const filled = [...container.querySelectorAll("*")].filter((el) => el.childElementCount === 0 && !el.textContent && / (?:\w+:)?bg-(?:foreground|current|wait|ok|stop) /.test(` ${el.getAttribute("class")} `));
    expect(filled.length).toBeGreaterThan(100);
    expect([...new Set(filled.filter((el) => !/forced-colors:/.test(el.getAttribute("class")!)).map((el) => `${el.closest("[data-part]")!.getAttribute("data-part")}: ${el.getAttribute("class")}`))]).toEqual([]);
  });

  // A canvas keeps its own light colours whatever the system sets. Its dark glass has to stay under it, or it is drawn white on white.
  it("keeps the dark glass under what is drawn on a canvas", () => {
    const { container } = render(<main>{CATALOG.filter((example) => ["Companion", "CompanionPager", "CompanionPortrait", "MemoryBank"].includes(example.name)).map((example) => <div key={example.name}>{example.node}</div>)}</main>);
    const drawn = [...container.querySelectorAll("canvas")];
    expect(drawn.length).toBeGreaterThan(6);
    for (const canvas of drawn) expect(canvas.closest("[class*='bg-(--hood)']")!.className).toContain("forced-color-adjust-none");
  });
});
