#!/usr/bin/env node
// Fails when a stylesheet or component leaves the kit's type and spacing scale.
//   node scripts/check-scale.mjs [files or folders...]
// Type: 12, 14 and 20px (text-xs, text-sm, text-xl). Spacing: Tailwind's 4px grid.
// Controls: 28px default (--control-compact) for buttons, tabs, selectors and toolbars; 32px (--control)
// for text fields and primary CTAs; 36px/40px touch targets under pointer-coarse only.
// Say why on the same line to keep an exception: scale-ok: <reason>
// Text: mono is for code, commands and diffs only (mono-ok: <what code it shows>). Nothing is cut to
// two lines or broken mid-word: a row uses Truncate or PathText, a paragraph wraps in full.
// Width: a size container takes no width from its content, so one without a w-* class on its line
// collapses in a flex row or a centred grid.
// Edges: a ghost button at the end of a row takes `flush`, not a margin set by hand.
// Letters: a class holds plain ASCII. The build writes other signs as codes, and Tailwind then makes no style.
import fs from "node:fs";
import path from "node:path";

const TYPE_PX = new Set([12, 14, 20]);
const TYPE_CLASSES = new Set(["xs", "sm", "xl"]);
const SPACE_PX = new Set([0, 1, 2, 4, 8, 12, 16, 24, 32, 48]);
const SPACE_STEPS = new Set(["0", "px", "0.5", "1", "2", "3", "4", "6", "8", "12", "auto"]);

const targets = process.argv.slice(2);
if (targets.length === 0) targets.push(path.resolve(import.meta.dirname, "../src"));

function* walk(target) {
  if (fs.statSync(target).isFile()) {
    yield target;
    return;
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    yield* walk(path.join(target, entry.name));
  }
}

const findings = [];
for (const file of targets.flatMap((t) => [...walk(t)])) {
  if (!/\.(css|tsx)$/.test(file)) continue;
  const css = file.endsWith(".css");
  let coarseDepth = 0;
  let inCoarseMedia = false;
  fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    const report = (what) => findings.push(`${path.relative(process.cwd(), file)}:${i + 1}  ${what}`);
    if (css) {
      if (/@media\s*\([^)]*pointer\s*:\s*coarse[^)]*\)/.test(line)) inCoarseMedia = true;
      if (inCoarseMedia) {
        for (const ch of line) {
          if (ch === "{") coarseDepth++;
          else if (ch === "}") {
            coarseDepth--;
            if (coarseDepth <= 0) {
              coarseDepth = 0;
              inCoarseMedia = false;
            }
          }
        }
      }
    }
    if (!line.includes("mono-ok:")) {
      const mono = css ? /font(?:-family)?:[^;]*mono/i.test(line) && !/^\s*--/.test(line) : /\bfont-mono\b/.test(line);
      if (mono) report("mono outside code");
    }
    if (/\bline-clamp-[2-9]|\bbreak-all\b|-webkit-line-clamp:\s*[2-9]/.test(line)) report("clamped or broken text");
    if (!css && /@container(?:\/[\w-]+)?(?=[\s"'`])/.test(line) && !/(?<=[\s"'`])w-/.test(line)) report("@container without a width");
    if (!css && /-\[[^\]\s]*[^\x00-\x7f][^\]\s]*\]/.test(line)) report("a sign in a class that Tailwind will not find");
    if (!css && /<(?:Button|CopyButton|SelectMenu|ModelPickerEffort)\b[^>]*[\s"'`]-m[lrx]-/.test(line)) report("a button moved by hand: use flush");
    if (line.includes("scale-ok:")) return;
    if (css) {
      if (!inCoarseMedia && /--control(?:-compact)?:\s*36px\b/.test(line)) {
        report("36px desktop control token (use 28px --control-compact or 32px --control)");
      }
      for (const m of line.matchAll(/font-size:\s*([\d.]+)px/g)) {
        if (!TYPE_PX.has(Number(m[1]))) report(`font-size ${m[1]}px`);
      }
      for (const m of line.matchAll(/(?:^|[\s;{])((?:padding|margin|gap|row-gap|column-gap)[a-z-]*):\s*([^;]+)/g)) {
        for (const v of m[2].matchAll(/(-?[\d.]+)px/g)) {
          if (!SPACE_PX.has(Math.abs(Number(v[1])))) report(`${m[1]} ${v[1]}px`);
        }
      }
      return;
    }
    for (const m of line.matchAll(/(?<=[\s"'`]|^)((?:[a-z0-9@\[\]>:&_-]+:)*)(?:min-)?(?:h|size)-(9|\[36px\])(?=[\s"'`]|$)/g)) {
      if (!m[1].includes("pointer-coarse:")) report(`fat desktop control height ${m[0]} (use --control-compact 28px or --control 32px)`);
    }
    for (const m of line.matchAll(/fontSize:\s*["']?([\d.]+)/g)) {
      if (!TYPE_PX.has(Number(m[1]))) report(`fontSize ${m[1]}`);
    }
    for (const m of line.matchAll(/\btext-(\[[\d.]+(?:px|rem)\]|xs|sm|base|lg|xl|[2-9]xl)(?=[\s"'`/]|$)/g)) {
      if (!TYPE_CLASSES.has(m[1])) report(`text-${m[1]}`);
    }
    for (const m of line.matchAll(/(?<=[\s"'`:!-]|^)(p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y)-(\[[^\]]+\]|[\d.]+|px|auto)(?=[\s"'`]|$)/g)) {
      // A marked row that stands in from the edge gives that much padding back.
      const inset = m[2].match(/^\[calc\((\d+)px-var\(--inset,0px\)\)\]$/);
      if (inset ? !SPACE_PX.has(Number(inset[1])) : !SPACE_STEPS.has(m[2])) report(`${m[1]}-${m[2]}`);
    }
  });
}

if (findings.length > 0) {
  console.error(findings.join("\n"));
  console.error(`\n${findings.length} values outside the scale.`);
  process.exit(1);
}
console.log("Scale check clean.");
