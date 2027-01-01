import type { LitTone } from "./faces-data.js";

/** Lamp colours behind glass, which is dark in both themes. */
export const LAMP_TONE: Record<LitTone, string> = {
  wait: "#f5a524",
  ok: "#45de86",
  stop: "#ff5f4c",
};

/** Cloth, and a fully lit lamp. */
export const LAMP = { bone: "#f5f2eb", lit: "#fffdf4" };

/** An unlit lamp is a trace of cloth on whatever black lies under it, so it fits every theme. */
export const UNLIT = 0.045;

/** Order in which the lamps of a 4 by 4 block come on, from 0 to 1. */
export const lampGrain = (x: number, y: number) => ([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5][(y & 3) * 4 + (x & 3)]! + 0.5) / 16;
