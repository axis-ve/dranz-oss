import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { makeServer } from '../src/server.js';
import { loadTimetable } from '../src/timetable.js';

let server;
let base;

before(async () => {
  const file = fileURLToPath(new URL('../data/timetable.json', import.meta.url));
  server = makeServer(await loadTimetable(file));
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});

after(() => server.close());

test('lists stops', async () => {
  const body = await (await fetch(`${base}/stops`)).json();
  assert.equal(body.stops.length, 5);
});

test('unknown stop is a 404', async () => {
  const res = await fetch(`${base}/stops/nowhere`);
  assert.equal(res.status, 404);
});
