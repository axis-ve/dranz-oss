import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { glassHues } from "@dranz-oss/ui";

const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const colours = (part: string) => new Map<string, string>([...part.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, name, value]) => [name!, value!] as const));
const [paper, night] = read("tokens.css").split('\n[data-theme="night"],').map(colours);
const [classicPaper, classicNight] = read("classic.css").split('\n:is([data-theme="night"]').map(colours);
const THEMES = { night: night!, paper: paper!, "classic-night": classicNight!, "classic-paper": classicPaper! };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ["background", "card", "popover", "secondary", "muted"];
const INKS = ["foreground", "card-foreground", "muted-foreground", "wait-ink", "ok-ink", "stop-ink"];
const CODE = ["syn-key", "syn-str", "syn-num", "syn-fn", "syn-type", "syn-meta", "syn-comment"];
const PAIRS = [
  ...SURFACES.flatMap((under) => INKS.map((ink) => [ink, under])),
  ...["card", "secondary"].flatMap((under) => CODE.map((ink) => [ink, under])),
  ["primary-foreground", "primary"],
  ["destructive-foreground", "destructive"],
] as Array<[string, string]>;

it("has the same colours in tokens.json", () => {
  const { color } = JSON.parse(readFileSync(new URL("../src/tokens.json", import.meta.url), "utf8")) as { color: Record<string, Record<string, { $value: string }>> };
  for (const [theme, tokens] of Object.entries(THEMES)) {
    for (const [name, value] of tokens) expect(color[theme]![name]?.$value, `${theme} ${name}`).toBe(value);
  }
});

it("gives the Classic look a value for every colour of the Lit one", () => {
  for (const classic of [classicNight!, classicPaper!]) expect([...classic.keys()].sort()).toEqual([...night!.keys()].sort());
});

describe.each(["night", "paper", "classic-night", "classic-paper"] as const)("%s colours", (theme) => {
  it("keep text readable, at 4.5 to 1 or more", () => {
    const tokens = THEMES[theme];
    const low = PAIRS.map(([ink, under]) => ({ pair: `${ink} on ${under}`, ratio: Number(contrast(tokens.get(ink)!, tokens.get(under)!).toFixed(2)) }));
    expect(low.filter((pair) => !(pair.ratio >= 4.5))).toEqual([]);
  });
});

it("shows every glass colour clearly on dark glass", () => {
  for (const provider of ["claude", "codex", "venice", "agy", "grok"] as const) {
    for (const hue of glassHues(provider)) expect(contrast(hue, THEMES.paper.get("glass") ?? THEMES.night.get("glass")!), `${provider} ${hue}`).toBeGreaterThanOrEqual(4.5);
  }
});
