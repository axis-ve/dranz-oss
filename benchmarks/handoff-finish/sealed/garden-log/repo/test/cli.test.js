import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../src/cli.js';

test('water, harvest and summary', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'garden-'));
  const lines = [];
  const io = { logFile: path.join(dir, 'log'), out: (l) => lines.push(l), err: (l) => lines.push(l) };
  await run(['water', 'north', '5', '--date', '2026-05-01'], io);
  await run(['harvest', 'north', 'chard', '120', '--date', '2026-05-02'], io);
  lines.length = 0;
  assert.equal(await run(['summary'], io), 0);
  assert.match(lines[0], /north\s+5 L\s+120 g/);
  await rm(dir, { recursive: true });
});
