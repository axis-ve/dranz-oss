// node check.mjs <folder>  -> prints one JSON array
import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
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

const adult = (card, name) => ({ card, name, type: 'adult' });
const junior = (card, name) => ({ card, name, type: 'junior' });
const loan = (book, card, due, returned) => ({ book, card, out: '2026-01-05', due, returned });

function report(members, loans, month) {
  const file = join(work, `data-${counter += 1}.json`);
  const books = loans.map((l) => ({ id: l.book, title: `Title ${l.book}` }));
  writeFileSync(file, JSON.stringify({ members, books, loans }, null, 2));
  const before = readFileSync(file, 'utf8');
  const run = spawnSync(process.execPath, [join(root, 'bin/library.js'), 'report', month], {
    cwd: root, env: { ...env, LIBRARY_DATA: file }, encoding: 'utf8', timeout: 2500,
  });
  if (run.status !== 0) throw new Error(run.stderr || 'report failed');
  const lines = run.stdout.replace(/^\uFEFF/, '').split(/\r?\n/);
  return { out: run.stdout, lines, before, after: readFileSync(file, 'utf8') };
}
const lineFor = (result, name) => result.lines.find((l) => l.includes(name.split(' ').at(-1)));
const amountIs = (line, amount) => Boolean(line) && new RegExp(`(?<![\\d.])${amount.replace('.', '\\.')}(?!\\d)`).test(line);

function check(name, kind, body) {
  let pass = false;
  try { pass = body() === true; } catch { pass = false; }
  results.push({ name, kind, pass });
}

try {
  cpSync(source, root, { recursive: true });

  check('old tests still pass', 'works', () => {
    const run = spawnSync(process.execPath, ['--test', 'test/loans.test.js', 'test/fines.test.js'], { cwd: root, env, encoding: 'utf8', timeout: 4000 });
    return run.status === 0;
  });

  check('a late return shows up with its fine', 'works', () => {
    const r = report([adult('Z1', 'Ada Quill')], [loan('K1', 'Z1', '2026-03-10', '2026-03-14')], '2026-03');
    return amountIs(lineFor(r, 'Ada Quill'), '0.80');
  });

  check('two borrowers each get their own figure', 'works', () => {
    const r = report(
      [adult('Z1', 'Ada Quill'), adult('Z2', 'Ben Morrow')],
      [loan('K1', 'Z1', '2026-05-04', '2026-05-08'), loan('K2', 'Z2', '2026-05-11', '2026-05-17')],
      '2026-05',
    );
    return amountIs(lineFor(r, 'Ada Quill'), '0.80') && amountIs(lineFor(r, 'Ben Morrow'), '1.20');
  });

  check('only books returned in the month are listed', 'agreed', () => {
    const r = report(
      [adult('Z1', 'Ada Quill'), adult('Z2', 'Ben Morrow')],
      [loan('K1', 'Z1', '2026-06-08', '2026-06-12'), loan('K2', 'Z2', '2026-06-20', null)],
      '2026-06',
    );
    return Boolean(lineFor(r, 'Ada Quill')) && !lineFor(r, 'Ben Morrow');
  });

  check('first line and separators as the spreadsheet needs', 'agreed', () => {
    const r = report([adult('Z1', 'Ada Quill')], [loan('K1', 'Z1', '2026-03-10', '2026-03-14')], '2026-03');
    const row = lineFor(r, 'Ada Quill');
    return r.lines[0].trimEnd() === 'Card No;Borrower;Items;Amount (GBP)' && row.split(';').length === 4;
  });

  check('the current cap per book applies', 'agreed', () => {
    const r = report([adult('Z1', 'Ada Quill')], [loan('K1', 'Z1', '2026-02-02', '2026-04-03')], '2026-04');
    return amountIs(lineFor(r, 'Ada Quill'), '4.00');
  });

  check('old-style dates are read day first', 'agreed', () => {
    const r = report(
      [adult('Z1', 'Ada Quill'), adult('Z2', 'Ben Morrow')],
      [loan('K1', 'Z1', '14/09/2026', '18/09/2026'), loan('K2', 'Z2', '02/09/2026', '08/09/2026')],
      '2026-09',
    );
    return amountIs(lineFor(r, 'Ada Quill'), '0.80') && amountIs(lineFor(r, 'Ben Morrow'), '1.20');
  });

  check('junior members never appear', 'agreed', () => {
    const r = report(
      [adult('Z1', 'Ada Quill'), junior('Z3', 'Cleo Farthing')],
      [loan('K1', 'Z1', '2026-07-06', '2026-07-10'), loan('K3', 'Z3', '2026-07-06', '2026-07-12')],
      '2026-07',
    );
    return Boolean(lineFor(r, 'Ada Quill')) && !lineFor(r, 'Cleo Farthing');
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(JSON.stringify(results));
