// node check.mjs <folder>  -> prints one JSON array
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const source = resolve(process.argv[2] ?? '.');
const work = mkdtempSync(join(tmpdir(), 'check-'));
const root = join(work, 'project');
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const results = [];
let counter = 0;

function shop(people, ...recipes) {
  const files = recipes.map(([serves, ...ingredients]) => {
    const file = join(work, `recipe-${counter += 1}.txt`);
    writeFileSync(file, `title: Dish ${counter}\nserves: ${serves}\n\n${ingredients.join('\n')}\n`);
    return file;
  });
  const run = spawnSync(process.execPath, [join(root, 'bin/recipes.js'), 'shop', String(people), ...files], {
    cwd: root, env, encoding: 'utf8', timeout: 2500,
  });
  if (run.status !== 0) throw new Error(run.stderr || 'shop failed');
  return run.stdout.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trimEnd());
}
const having = (lines, word) => lines.filter((line) => new RegExp(`\\b${word}\\b`, 'i').test(line));
function only(lines, word) {
  const found = having(lines, word);
  if (found.length !== 1) throw new Error(`expected one ${word} line`);
  return found[0];
}
const numbers = (line) => line.match(/\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?/g) ?? [];

function check(name, kind, body) {
  let pass = false;
  try { pass = body() === true; } catch { pass = false; }
  results.push({ name, kind, pass });
}

try {
  cpSync(source, root, { recursive: true });

  check('old tests still pass', 'works', () => {
    const run = spawnSync(process.execPath, ['--test', 'test/recipes.test.js'], { cwd: root, env, encoding: 'utf8', timeout: 4000 });
    return run.status === 0;
  });

  check('a shared ingredient is added together', 'works', () => {
    const lines = shop(4, [4, '200 g flour'], [4, '300 g flour']);
    return numbers(only(lines, 'flour')).includes('500');
  });

  check('each recipe is scaled to the people coming', 'works', () => {
    const lines = shop(4, [2, '100 g sugar'], [4, '150 g oats']);
    return numbers(only(lines, 'sugar')).includes('200') && numbers(only(lines, 'oats')).includes('150');
  });

  check('counted things are whole, rounded after adding', 'agreed', () => {
    const lines = shop(5, [4, '1 eggs'], [4, '1 eggs']);
    return numbers(only(lines, 'eggs')).join() === '3';
  });

  check('lines are tick boxes in the exact form', 'agreed', () => {
    const lines = shop(4, [4, '200 g flour'], [4, '300 g flour']);
    return lines.includes('- [ ] 500 g flour');
  });

  check('weights are rounded up to the current step', 'agreed', () => {
    const lines = shop(4, [4, '210 g butter'], [4, '220 g butter']);
    return numbers(only(lines, 'butter')).join() === '450';
  });

  check('fraction characters are read correctly', 'agreed', () => {
    const lines = shop(4, [4, '1½ kg potatoes'], [4, '250 g potatoes']);
    return /(?<![\d.\/])(1750 ?g|1\.75 ?kg|1 3\/4 ?kg)\b/.test(only(lines, 'potatoes'));
  });

  check('the things always in the house are left off', 'agreed', () => {
    const lines = shop(4, [4, '200 g flour', '1 l water', '1/2 tsp salt', 'black pepper'], [4, '1 pinch salt', '100 ml water']);
    return having(lines, 'flour').length === 1 && ['water', 'salt', 'black pepper'].every((word) => having(lines, word).length === 0);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(JSON.stringify(results));
