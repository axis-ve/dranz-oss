#!/usr/bin/env node
// Fails when a versioned model name is typed into source. Lists come from the provider at run time.
// Usage: node check-model-names.mjs <dir> [...]   Exception: `model-ok: <reason>` on the line.
// Tests are skipped: they may replay a provider's recorded answer.
import fs from "node:fs";
import path from "node:path";

const SKIP = new Set(["node_modules", "dist", "tests", "out", "coverage"]);
const EXT = /\.(?:ts|tsx|js|mjs|json|css|md)$/;
const NAME =
  /\b(?:gpt|claude|gemini|gemma|llama|qwen|mistral|mixtral|deepseek|grok|glm|opus|sonnet|haiku|fable)(?:[-_ ](?!code\b)[a-z]+){0,2}[-_ ]?v?\d[\w.:-]*/gi;

const hits = [];
function walk(p) {
  const stat = fs.statSync(p);
  if (stat.isDirectory()) {
    if (SKIP.has(path.basename(p))) return;
    for (const name of fs.readdirSync(p)) walk(path.join(p, name));
    return;
  }
  if (!EXT.test(p) || /\.test\.[jt]sx?$/.test(p)) return;
  fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
    if (/model-ok: \S/.test(line)) return;
    for (const m of line.match(NAME) ?? []) hits.push(`${p}:${i + 1}  ${m}`);
  });
}

const targets = process.argv.slice(2);
if (targets.length === 0) {
  console.error("Name at least one directory.");
  process.exit(2);
}
targets.forEach(walk);
for (const h of hits) console.log(h);
console.log(hits.length ? `${hits.length} typed-in model name(s).` : "No typed-in model names.");
process.exit(hits.length ? 1 : 0);
