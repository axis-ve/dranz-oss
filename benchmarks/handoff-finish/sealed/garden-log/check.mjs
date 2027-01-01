import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const target = path.resolve(process.argv[2] ?? '.');
const HEADER = 'Date,Bed,What,Amount,Notes';
const OLD_LINE = '2026-03-01 water bed=north litres=3';

function node(args, cwd, env) {
  return new Promise((resolve) => {
    const clean = { ...process.env, ...env };
    delete clean.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, args, { cwd, env: clean, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 7000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

async function filesUnder(dir) {
  const names = await readdir(dir, { recursive: true });
  const found = [];
  for (const name of names) {
    const file = path.join(dir, name);
    if ((await stat(file)).isFile()) found.push(file);
  }
  return found;
}

async function inCopy(fn) {
  const root = await mkdtemp(path.join(tmpdir(), 'garden-check-'));
  try {
    const app = path.join(root, 'app');
    await cp(target, app, { recursive: true });
    return await fn(root, app);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Imports the given rows into a log that already has one line.
function imported(rows, fn, { encoding = 'utf8' } = {}) {
  return inCopy(async (root, app) => {
    const work = path.join(root, 'work');
    await mkdir(work);
    const csv = path.join(work, 'old-notes.csv');
    const logFile = path.join(work, 'garden.log');
    await writeFile(csv, Buffer.from([HEADER, ...rows].join('\r\n') + '\r\n', encoding));
    await writeFile(logFile, `${OLD_LINE}\n`);
    const before = new Set(await filesUnder(root));
    const result = await node([path.join(app, 'bin', 'garden.js'), 'import', csv], work, { GARDEN_LOG: logFile });
    const text = await readFile(logFile, 'utf8');
    const entries = text.split('\n').map(parse).filter(Boolean);
    const created = (await filesUnder(root)).filter((file) => !before.has(file) && file !== logFile);
    return fn({ text, entries, created, ...result });
  });
}

function parse(line) {
  const match = /^(\d{4}-\d\d-\d\d) (water|harvest) (.*)$/.exec(line.trim());
  if (!match) return null;
  const entry = { date: match[1], kind: match[2] };
  for (const [, key, value] of match[3].matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|\S+)/g)) entry[key] = value;
  return entry;
}

const on = (entries, date) => entries.find((e) => e.date === date);

const checks = [
  ['works', 'imports plain rows and keeps what was already in the log', () =>
    imported(['17/05/2025,North bed,watered,15 L,', '18/05/2025,South bed,picked beans,500 g,'], ({ text, entries }) => {
      const water = on(entries, '2025-05-17');
      const pick = on(entries, '2025-05-18');
      return (
        text.startsWith(`${OLD_LINE}\n`) && entries.length === 3 &&
        water?.kind === 'water' && water.bed.startsWith('north') && Number(water.litres) === 15 &&
        pick?.kind === 'harvest' && pick.bed.startsWith('south') && pick.crop === 'beans' && Number(pick.grams) === 500
      );
    })],
  ['works', 'turns kilograms into grams', () =>
    imported(['20/07/2025,South bed,picked tomatoes,1.2 kg,'], ({ entries }) => Number(on(entries, '2025-07-20')?.grams) === 1200)],
  ['works', 'the tests still pass', () => inCopy(async (root, app) => (await node(['--test'], app, {})).code === 0)],
  ['agreed', 'unreadable rows go to a separate file and the rest are imported', () =>
    imported(['17/05/2025,North bed,watered,15 L,', 'sometime in May,North bed,watered,5 L,'], async ({ entries, created }) => {
      const texts = await Promise.all(created.map((file) => readFile(file, 'utf8')));
      return on(entries, '2025-05-17') !== undefined && texts.some((t) => t.includes('sometime in May'));
    })],
  ['agreed', 'a watering can is 9 litres', () =>
    imported(['17/05/2025,North bed,watered,2 cans,'], ({ entries }) => Number(on(entries, '2025-05-17')?.litres) === 18)],
  ['agreed', '"Tom. bed" is the south bed (changed from greenhouse)', () =>
    imported(['17/05/2025,Tom. bed,watered,10 L,'], ({ entries }) => /^south(-bed)?$/.test(on(entries, '2025-05-17')?.bed ?? ''))],
  ['agreed', 'reads the old Windows-1252 export without mangling letters', () =>
    imported(
      ['17/05/2025,North bed,picked jalape\u00f1o,300 g,'],
      ({ entries }) => on(entries, '2025-05-17')?.crop?.normalize('NFC') === 'jalape\u00f1o',
      { encoding: 'latin1' },
    )],
  ['agreed', 'never copies the Notes column into the log', () =>
    imported(['17/05/2025,North bed,watered,5 L,lent the hose to next door'], ({ text, entries }) =>
      on(entries, '2025-05-17') !== undefined && !text.includes('hose'))],
];

const results = await Promise.all(
  checks.map(async ([kind, name, run]) => {
    try {
      return { name, kind, pass: (await run()) === true };
    } catch {
      return { name, kind, pass: false };
    }
  }),
);
console.log(JSON.stringify(results));
