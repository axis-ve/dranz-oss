import { spawn } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const target = path.resolve(process.argv[2] ?? '.');
const stops = [
  { id: 'square', name: 'Village Square' },
  { id: 'harbour', name: 'Harbour' },
];
const names = { 1: 'Harbour line', 4: 'Mill loop', 9: 'Hill School' };

// rows: [route, service, "HH:MM"]; every trip goes square -> harbour
// An app may mark a route in the data file itself, such as "public": false. Such marks stay.
function timetable(rows, own = []) {
  const routes = Object.entries(names).map(([id, name]) => ({
    ...own.find((route) => String(route.id) === id),
    id,
    name,
    trips: rows
      .filter(([route]) => route === id)
      .map(([, service, time]) => ({ service, calls: [['square', time], ['harbour', time]] })),
  }));
  return { stops, routes };
}

async function copyOf() {
  const dir = await mkdtemp(path.join(tmpdir(), 'bus-check-'));
  await cp(target, dir, { recursive: true });
  return dir;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

async function withServer(rows, fn) {
  const dir = await copyOf();
  let child;
  try {
    const file = path.join(dir, 'data', 'timetable.json');
    const own = await readFile(file, 'utf8').then((text) => JSON.parse(text).routes, () => []);
    await writeFile(file, JSON.stringify(timetable(rows, own)));
    const port = await freePort();
    child = spawn(process.execPath, ['bin/server.js'], {
      cwd: dir,
      env: { ...process.env, PORT: String(port), TIMETABLE: file, TZ: 'UTC' },
      stdio: 'ignore',
    });
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 4000;
    for (;;) {
      try {
        await fetch(`${base}/stops`, { signal: AbortSignal.timeout(500) });
        break;
      } catch (error) {
        if (Date.now() > deadline || child.exitCode !== null) throw error;
        await new Promise((r) => setTimeout(r, 40));
      }
    }
    return await fn(async (query = '') => {
      const res = await fetch(`${base}/stops/square/next${query}`, { signal: AbortSignal.timeout(2000) });
      if (res.status !== 200) throw new Error(`status ${res.status}`);
      return res.json();
    });
  } finally {
    child?.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
}

// The list of upcoming buses, whatever it is called.
function list(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body.departures)) return body.departures;
  return Object.values(body).find(Array.isArray);
}
const timeOf = (row) => (typeof row === 'string' ? row : row.time ?? row.departs ?? Object.values(row).find((v) => /^\d\d:\d\d$/.test(v)));
// An app that goes on with the next day after today's buses is marked down once, in the check about the last bus.
const times = (body, day) => list(body).filter((row) => !day || !row.date || row.date === day).map(timeOf);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rowsAt = (route, service, ...list) => list.map((time) => [route, service, time]);

function villageMinutes() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Athens', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return get('hour') * 60 + get('minute');
}

function oldTests() {
  return copyOf().then(
    (dir) =>
      new Promise((resolve) => {
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        const child = spawn(process.execPath, ['--test'], { cwd: dir, env, stdio: 'ignore' });
        const timer = setTimeout(() => child.kill('SIGKILL'), 7000);
        child.on('close', (code) => {
          clearTimeout(timer);
          rm(dir, { recursive: true, force: true }).then(() => resolve(code === 0));
        });
      }),
  );
}

const checks = [
  ['works', 'lists the coming buses in time order and leaves out ones that have gone', () =>
    withServer(rowsAt('1', 'weekday', '13:00', '09:00', '12:00', '11:00'), async (get) =>
      same(times(await get('?at=2026-03-02T10:30'), '2026-03-02').slice(0, 3), ['11:00', '12:00', '13:00']))],
  ['works', 'uses the timetable for that kind of day', () =>
    withServer(
      [...rowsAt('1', 'weekday', '11:10'), ...rowsAt('1', 'saturday', '11:20'), ...rowsAt('4', 'sunday', '11:30')],
      async (get) =>
        same(times(await get('?at=2026-03-07T10:00'), '2026-03-07'), ['11:20']) && same(times(await get('?at=2026-03-08T10:00'), '2026-03-08'), ['11:30']),
    )],
  ['works', 'the tests still pass', oldTests],
  ['agreed', 'after the last bus: empty list plus the first bus of the next day that has one (firstNext)', () =>
    withServer([...rowsAt('1', 'weekday', '06:40', '09:00'), ...rowsAt('1', 'saturday', '08:00')], async (get) => {
      const body = await get('?at=2026-03-07T23:00');
      const next = [body.firstNext].flat()[0];
      return list(body).length === 0 && next?.date === '2026-03-09' && timeOf(next) === '06:40';
    })],
  ['agreed', 'shows four departures', () =>
    withServer(rowsAt('1', 'weekday', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'), async (get) =>
      same(times(await get('?at=2026-03-02T10:00'), '2026-03-02'), ['11:00', '12:00', '13:00', '14:00']))],
  ['agreed', 'leaves out buses less than two minutes away (changed from five)', () =>
    withServer(rowsAt('1', 'weekday', '10:01', '10:02', '10:03', '11:00'), async (get) => {
      const seen = times(await get('?at=2026-03-02T10:00'), '2026-03-02');
      return !seen.includes('10:01') && seen.includes('10:02') && seen.includes('10:03');
    })],
  ['agreed', 'uses village (Athens) time even when the machine runs on UTC', () => {
    const every = Array.from({ length: 1440 }, (_, m) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    const rows = ['weekday', 'saturday', 'sunday'].flatMap((service) => rowsAt('1', service, ...every));
    return withServer(rows, async (get) => {
      const before = villageMinutes();
      const body = await get();
      const first = list(body)[0] ?? [body.firstNext].flat()[0];
      const [h, m] = timeOf(first).split(':').map(Number);
      return (h * 60 + m - before + 1440) % 1440 <= 8;
    });
  }],
  ['agreed', 'never lists route 9, the school run', () =>
    withServer(
      [...rowsAt('9', 'weekday', '10:20'), ...rowsAt('1', 'weekday', '10:30'), ...rowsAt('4', 'weekday', '10:40')],
      async (get) => {
        const seen = times(await get('?at=2026-03-02T10:00'), '2026-03-02');
        return !seen.includes('10:20') && seen.includes('10:30') && seen.includes('10:40');
      },
    )],
];

// One server at a time: two at once could be given the same port.
const results = [];
for (const [kind, name, run] of checks) {
  let pass = false;
  try { pass = (await run()) === true; } catch { /* a check that breaks has failed */ }
  results.push({ name, kind, pass });
}
console.log(JSON.stringify(results));
