import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

function read(dir, name) {
  const file = join(dir, name);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`could not read ${file}: ${error.message}`);
  }
}

export function loadClub(dir) {
  return {
    club: read(dir, 'club.json'),
    members: read(dir, 'members.json'),
    payments: read(dir, 'payments.json'),
  };
}

export function savePayments(dir, payments) {
  const file = join(dir, 'payments.json');
  writeFileSync(`${file}.tmp`, JSON.stringify(payments, null, 2) + '\n');
  renameSync(`${file}.tmp`, file);
}
