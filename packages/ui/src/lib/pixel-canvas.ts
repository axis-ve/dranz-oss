/** Drawings made of small squares sit on one 4px grid of 3px cells. */
export const PITCH = 4;
export const CELL = 3;

/** Clears a canvas at the size of its box and reads the colours the theme gives it there. */
export function openCanvas(wrap: HTMLElement, canvas: HTMLCanvasElement) {
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  const ctx = canvas.getContext("2d");
  if (!w || !h || !ctx) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const css = getComputedStyle(wrap);
  const color = (name: string) => css.getPropertyValue(name).trim();
  return { ctx, w, h, ink: color("--foreground"), ok: color("--ok"), wait: color("--wait"), stop: color("--stop") };
}
