import type { ProviderId } from "@dranz-oss/protocol";
import type { CloakyState } from "./faces-data.js";

const NONE: readonly string[] = [];

// Seen on a white and on a black card, so one set serves both themes.
const HUES: Partial<Record<ProviderId, readonly string[]>> = {
  claude: ["#f06e2c"],
  codex: ["#2f6bff"],
  agy: ["#3da870", "#e6a121", "#f24f33", "#8c6bdb", "#2e85f7"],
  grok: ["#7c8594"],
};

/** The colours a provider is known by, for drawings on the page. None means the ink of the page. */
export function providerHues(provider: ProviderId | undefined): readonly string[] {
  return (provider && HUES[provider]) ?? NONE;
}

// Equally light, so no agent looks louder than another behind glass. Too pale for a light page: use `pageHue` there.
const GLASS_HUES: Partial<Record<ProviderId, readonly string[]>> = {
  claude: ["#e37f58"],
  codex: ["#5492ec"],
  venice: ["#65d2d2"],
  agy: ["#80b3fd", "#30c8cf", "#76c788", "#c9b04f", "#ee9a69", "#f39098", "#dc95d5"],
  grok: ["#cfd4dc"],
};

// Only one colour is lit at a time: these states have a light or a meaning of their own.
const OWN_LIGHT: ReadonlySet<CloakyState> = new Set(["approval", "question", "limited", "done", "failed", "stopped", "asleep"]);

/**
 * The same for the lamps behind the dark glass of `CompanionPortrait` and `Companion`. Colour
 * there means the work goes to somebody else's service, so models on this computer have none. Given
 * the companion's state, none while that state has a light of its own. Put the provider's mark or
 * name beside it: Claude's orange and the red of a failure look alike to many people.
 */
export function glassHues(provider: ProviderId | undefined, state?: CloakyState): readonly string[] {
  return (provider && !(state && OWN_LIGHT.has(state)) && GLASS_HUES[provider]) || NONE;
}

/** One of the colours from `glassHues` or `hueAt`, deep enough to be seen on a light page too. */
export function pageHue(hue: string): string {
  return `light-dark(oklch(from ${hue} calc(l - 0.12) calc(c * 1.25) h), ${hue})`;
}

const SWEEP_MS = 14_000;
const SHADES = 28;

/** The colour of one lamp in a row, `along` it from 0 to 1. One hue stays put. Several run into each other and drift with `now`. */
export function hueAt(hues: readonly string[], along: number, now = 0): string {
  if (hues.length === 1) return hues[0]!;
  const turn = (((along - now / SWEEP_MS) % 1) + 1) % 1;
  const at = (Math.floor(turn * SHADES) / SHADES) * hues.length;
  const from = hues[Math.floor(at) % hues.length]!;
  const to = hues[(Math.floor(at) + 1) % hues.length]!;
  const part = (i: number) => {
    const a = parseInt(from.slice(i, i + 2), 16);
    return Math.round(a + (parseInt(to.slice(i, i + 2), 16) - a) * (at % 1));
  };
  return `rgb(${part(1)}, ${part(3)}, ${part(5)})`;
}
