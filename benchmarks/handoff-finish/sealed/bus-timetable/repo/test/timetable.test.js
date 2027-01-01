import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { departuresFrom, loadTimetable, routesAt } from '../src/timetable.js';

const timetable = await loadTimetable(fileURLToPath(new URL('../data/timetable.json', import.meta.url)));

test('routes calling at a stop', () => {
  assert.deepEqual(routesAt(timetable, 'mill').map((r) => r.id), ['4']);
});

test('departures are sorted and leave out arrivals', () => {
  const times = departuresFrom(timetable, 'square', 'weekday').map((d) => d.time);
  assert.deepEqual(times, [...times].sort());
  assert.equal(departuresFrom(timetable, 'harbour', 'weekday').length, 0);
});
