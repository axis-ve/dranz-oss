#!/usr/bin/env node
import { run } from '../src/cli.js';

process.exitCode = await run(process.argv.slice(2), {
  logFile: process.env.GARDEN_LOG ?? 'garden.log',
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
