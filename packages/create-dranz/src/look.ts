// An app's own look from one colour, by day and by night. Everything readable is checked here, so nobody has to.

type Rgb = [number, number, number];

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function parse(hex: string): Rgb {
  const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex.trim());
  const full = short ? short.slice(1).map((c) => c + c).join("") : /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1];
  if (!full) throw new Error(`"${hex}" is not a colour. Write it like #1f5c46.`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255) as Rgb;
}

const hexOf = (rgb: Rgb) => `#${rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("")}`;

/** Lightness, colourfulness and hue, in OKLCH: equal steps look equal. */
function toLch(rgb: Rgb): [number, number, number] {
  const [r, g, b] = rgb.map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, bb), Math.atan2(bb, a)];
}

/** Takes colour away until the screen can show it. */
function fromLch(L: number, C: number, h: number): Rgb {
  for (let c = C; ; c -= 0.004) {
    const [a, b] = [Math.max(0, c) * Math.cos(h), Math.max(0, c) * Math.sin(h)];
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (c <= 0 || rgb.every((v) => v >= -0.0005 && v <= 1.0005)) return rgb.map((v) => toGamma(Math.min(1, Math.max(0, v)))) as Rgb;
  }
}

/** How well one colour can be read on another, as WCAG counts it. */
export function contrast(a: string, b: string): number {
  const light = (hex: string) => { const [r, g, bl] = parse(hex).map(toLinear) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export type Look = Record<string, string>;

export function lookFrom(colour: string): { day: Look; night: Look } {
  const brand = hexOf(parse(colour));
  const [L, C, h] = toLch(parse(colour));
  const at = (l: number, c: number) => hexOf(fromLch(l, Math.min(c, C), h));
  /** Moves a colour towards dark or light until it can be read on all of these. */
  const until = (start: number, step: number, c: number, needs: number, ...on: string[]) => {
    for (let l = start; ; l += step) {
      const made = at(l, c);
      if (on.every((ground) => contrast(made, ground) >= needs) || l <= 0 || l >= 1) return made;
    }
  };

  const day: Look = { background: at(0.974, 0.008), card: at(0.995, 0.003), muted: at(0.938, 0.016) };
  day.foreground = at(0.23, 0.025);
  day["muted-foreground"] = until(0.5, -0.01, 0.03, 4.6, day.background!, day.card!, day.muted!);
  day.border = at(0.885, 0.018);
  day.input = until(0.66, -0.01, 0.03, 3, day.background!, day.card!);
  // The person's colour stays what it is when one of the two inks can be read on it.
  const ink = ["#ffffff", day.foreground!].find((text) => contrast(brand, text) >= 4.5);
  day.primary = ink ? brand : until(L, -0.01, C, 4.5, "#ffffff");
  day["primary-foreground"] = ink ?? "#ffffff";
  day.ring = until(L, -0.01, C, 3, day.background!, day.card!);

  const night: Look = { background: at(0.19, 0.012), card: at(0.232, 0.014), muted: at(0.285, 0.018) };
  night.foreground = at(0.95, 0.012);
  night["muted-foreground"] = until(0.72, 0.01, 0.025, 4.6, night.background!, night.card!, night.muted!);
  night.border = at(0.33, 0.02);
  night.input = until(0.5, 0.01, 0.025, 3, night.background!, night.card!);
  night.primary = until(Math.max(L, 0.78), 0.01, 0.13, 4.5, night.background!, night.card!);
  night["primary-foreground"] = night.background!;
  night.ring = night.primary;

  for (const look of [day, night]) {
    for (const same of ["card", "popover", "secondary", "accent"]) look[`${same}-foreground`] = look.foreground!;
    Object.assign(look, { popover: look.card, secondary: look.muted, accent: look.muted });
  }
  return { day, night };
}

/** What goes at the end of the app's styles.css. */
export function lookCss(colour: string): string {
  const { day, night } = lookFrom(colour);
  const block = (where: string, look: Look, more = "") => `${where} {\n${Object.entries(look).map(([name, value]) => `  --${name}: ${value};\n`).join("")}${more}}\n`;
  return `\n/* This app's own look, made from ${hexOf(parse(colour))}. Every part of the kit follows it. */\n${block(":root", day, "  --radius: 8px;\n")}\n${block(`[data-theme="night"]`, night)}`;
}
