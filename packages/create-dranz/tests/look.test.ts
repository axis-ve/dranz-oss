import { expect, it } from "vitest";
import { contrast, lookCss, lookFrom } from "../src/look.js";

// Brands people really have, and the ones that are hard to read on: yellow, white, black, grey, neon.
const COLOURS = ["#1f5c46", "#294c3c", "#F5A524", "#ffff00", "#ffffff", "#000000", "#808080", "#00ff66", "#ff0055", "#0a84ff", "#7c3aed", "#8a5a2b", "#fa0", "#123"];

it.each(COLOURS)("everything can be read in the look made from %s", (colour) => {
  for (const look of Object.values(lookFrom(colour))) {
    for (const [text, grounds] of [["foreground", ["background", "card", "muted"]], ["muted-foreground", ["background", "card", "muted"]], ["primary-foreground", ["primary"]]] as const)
      for (const ground of grounds) expect(contrast(look[text]!, look[ground]!), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    for (const line of ["input", "ring"]) expect(contrast(look[line]!, look.background!), line).toBeGreaterThanOrEqual(3);
  }
});

it("keeps the person's own colour when it can be read", () => {
  expect(lookFrom("#1F5C46").day.primary).toBe("#1f5c46");
  expect(lookFrom("#f5a524").day).toMatchObject({ primary: "#f5a524" });
});

it("says what is wrong with a colour it cannot read", () => {
  expect(() => lookCss("greenish")).toThrow(/"greenish" is not a colour/);
});
