import { later } from "./later.js";

/** Colours for code. The grammars come with the first code on the page; until then it stands without colour. */
export const highlighter = later(() => import("./highlight.js"));
