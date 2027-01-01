import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, parseMoment, serviceFor, toMinutes } from '../src/time.js';

test('minutes since midnight', () => {
  assert.equal(toMinutes('00:00'), 0);
  assert.equal(toMinutes('18:10'), 1090);
  assert.throws(() => toMinutes('25:00'));
});

test('kind of day', () => {
  assert.equal(serviceFor('2026-03-06'), 'weekday');
  assert.equal(serviceFor('2026-03-07'), 'saturday');
  assert.equal(serviceFor('2026-03-08'), 'sunday');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
});

test('parsing a moment', () => {
  assert.deepEqual(parseMoment('2026-03-02T08:15'), { date: '2026-03-02', minutes: 495 });
  assert.equal(parseMoment('2026-02-30T08:15'), null);
  assert.equal(parseMoment('tomorrow'), null);
});
