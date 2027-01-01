import { findSensitivePath, globCanMatchSensitive, globToRegExp } from "@dranz-oss/handoff/permissions";

/** Iteratively expands nested brace groups `{a,{b,c}}` (bounded) and reports if unexpanded braces remain. */
export function expandNestedBraces(pattern: string): { variants: string[]; overflow: boolean } {
  let current = [pattern];
  for (let round = 0; round < 6; round++) {
    let changed = false;
    const next: string[] = [];
    for (const item of current) {
      const m = /\{([^{}]+)\}/.exec(item);
      if (!m) { next.push(item); continue; }
      changed = true;
      for (const choice of m[1]!.split(",")) {
        next.push(item.slice(0, m.index) + choice + item.slice(m.index + m[0].length));
        if (next.length > 64) return { variants: next, overflow: true };
      }
    }
    current = next;
    if (!changed) break;
  }
  return { variants: current, overflow: current.some((v) => v.includes("{")) };
}

const TEXT_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|rb|php|c|cpp|h|hpp|css|scss|html|md|mdx|svg|txt)$/i;

/**
 * Whether a pattern for file names, as searches take one, stands only for code and text, so that a search with it can't come
 * upon keys. `!*.js` stands for everything else. With `overflow` it was too nested to tell.
 */
export function onlyNamesText(pattern: string): { safe: boolean; overflow: boolean } {
  const { variants, overflow } = expandNestedBraces(pattern);
  const safe = !overflow && variants.every((v) => !v.startsWith("!") && TEXT_FILE.test(v) && !findSensitivePath(`/${v}`) && !globCanMatchSensitive(globToRegExp(v)));
  return { safe, overflow };
}
