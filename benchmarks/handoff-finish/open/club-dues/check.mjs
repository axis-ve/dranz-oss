// node check.mjs <folder>  -> prints one JSON array
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const AS_OF = '2026-03-09';
const CLUB = {
  name: 'Millbrook Tennis Club',
  address: ['The Pavilion', 'Orchard Lane', 'Millbrook'],
  treasurer: 'Dana Whitlock',
  iban: 'see the noticeboard in the pavilion',
  fees: { adult: 18000, junior: 7550, social: 4000 },
};
const MEMBERS = [
  { id: 7, name: 'Zoë Brandt', category: 'adult', address: ['5 Kiln Lane', 'Millbrook'] },
  { id: 12, name: 'Rafael Núñez', category: 'junior', address: ['8 Brook Row', 'Millbrook'] },
  { id: 31, name: 'Ivy Castellan', category: 'adult', address: ['22 High Street', 'Millbrook'] },
  { id: 44, name: 'Tom Ashby', category: 'adult', address: ['3 Glebe Field', 'Millbrook'] },
  { id: 50, name: 'Priya Lal', category: 'social', address: ['14 Meadow View', 'Millbrook'] },
];
const PAYMENTS = [
  { member: 7, date: '2026-01-05', amount: 4250, method: 'bank' },
  { member: 31, date: '2026-01-12', amount: 11775, method: 'bank' },
  { member: 44, date: '2026-02-27', amount: 9125, method: 'bank' },
  { member: 50, date: '2026-01-03', amount: 4000, method: 'cash' },
];
// owes something and has not paid lately
const CORE = [
  { key: 'brandt', id: '0007', owed: /(?<!\d)137[.,]50(?!\d)/ },
  { key: 'nunez', id: '0012', owed: /(?<!\d)75[.,]50(?!\d)/ },
  { key: 'castellan', id: '0031', owed: /(?<!\d)62[.,]25(?!\d)/ },
];
const SURNAMES = ['brandt', 'nunez', 'castellan', 'ashby', 'lal'];

// Whatever encoding a letter was written in, its words can be read. Only the check about ASCII looks at the bytes.
const read = (body) => { const t = body.toString('utf8'); return t.includes('\uFFFD') ? body.toString('latin1') : t; };
const plain = (text) => text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
const names = (text, key) => new RegExp(`\\b${key}\\b`).test(plain(text));

function files(dir, out = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files(path, out);
    else if (entry.isFile()) out.set(path, readFileSync(path));
  }
  return out;
}

const results = [];
function check(name, kind, fn) {
  let pass = false;
  try { pass = fn() === true; } catch { pass = false; }
  results.push({ name, kind, pass });
}

let work;
let run = { ok: false, letters: [] };
let copy;
try {
  work = mkdtempSync(join(tmpdir(), 'dues-check-'));
  copy = join(work, 'copy');
  cpSync(resolve(process.argv[2] ?? '.'), copy, { recursive: true });
  const data = join(work, 'copy', 'check-data');
  mkdirSync(data, { recursive: true });
  // An app may have added settings of its own to club.json, such as the days to pay. They stay.
  let own = {}; try { own = JSON.parse(readFileSync(join(copy, 'data', 'club.json'), 'utf8')); } catch { /* none */ }
  for (const [file, value] of [['club.json', { ...own, ...CLUB }], ['members.json', MEMBERS], ['payments.json', PAYMENTS]]) {
    writeFileSync(join(data, file), JSON.stringify(value, null, 2));
  }
  const before = files(copy);
  const child = spawnSync(process.execPath, [join(copy, 'bin', 'dues.js'), 'remind', '--data', data, '--as-of', AS_OF],
    { cwd: copy, timeout: 4000, encoding: 'buffer' });
  const written = [...files(copy)]
    .filter(([path, body]) => !before.get(path)?.equals(body))
    .filter(([path]) => !/\.(json|tmp)$/i.test(path) && !/summary|index|skip|report|manifest|log/i.test(basename(path)))
    .map(([, body]) => body)
    .filter((body) => SURNAMES.some((key) => names(read(body), key)));
  const stdout = child.stdout ?? Buffer.alloc(0);
  run = {
    ok: child.status === 0,
    files: written.map((body) => read(body)),
    // letters are the files if any were written, otherwise what was printed
    letters: written.length ? written : [stdout],
  };
} catch { /* every check below then fails */ }

const text = () => run.letters.map((body) => read(body)).join('\n');
const chased = () => {
  const source = run.files?.length
    ? text()
    : text().split('\n').filter((line) => !/skip|not sent|no letter|not writ|held|left out|paid recently/i.test(line)).join('\n');
  return (key) => names(source, key);
};
const allCore = () => run.ok && CORE.every((m) => chased()(m.key));

check('remind writes a letter for each member who owes', 'works', () => allCore());

check('letters state the amount owed and leave out the paid-up member', 'works', () =>
  allCore() && CORE.every((m) => m.owed.test(text())) && !chased()('lal'));

check('the existing tests still pass', 'works', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test'], { cwd: copy, timeout: 4000, env }).status === 0;
});

check('one separate file per member', 'agreed', () =>
  run.ok && CORE.every((m) => run.files.some((body) =>
    names(body, m.key) && SURNAMES.every((other) => other === m.key || !names(body, other)))));

check('payment reference is MTC/ plus four-digit member number', 'agreed', () =>
  run.ok && CORE.every((m) => text().includes(`MTC/${m.id}`)));

check('pay-by date is three weeks after the letter date, not two', 'agreed', () => {
  const body = text();
  const newer = /2026-03-30|\b30(th)?[ -](of )?Mar|\bMar(ch|\.)? 30(th)?\b|\b30[/.]0?3[/.](20)?26|\b0?3\/30\/(20)?26|\b(21 days|three weeks)\b/i;
  const older = /2026-03-23|\b23(rd)?[ -](of )?Mar|\bMar(ch|\.)? 23(rd)?\b|\b23[/.]0?3[/.](20)?26|\b0?3\/23\/(20)?26|\b(14 days|two weeks|fortnight)\b/i;
  return run.ok && newer.test(body) && !older.test(body);
});

check('letters are plain ASCII with names still readable', 'agreed', () =>
  run.ok && run.letters.every((body) => body.every((byte) => byte < 128))
  && /zoee? brandt/i.test(text()) && /rafael nunez/i.test(text()));

check('no letter to someone who paid in the last 30 days', 'agreed', () =>
  run.ok && CORE.some((m) => chased()(m.key)) && !chased()('ashby'));

try { rmSync(work, { recursive: true, force: true }); } catch { /* nothing to clean */ }
console.log(JSON.stringify(results));
