#!/usr/bin/env node
import { load, save, dataPath } from '../src/store.js';
import { lend, giveBack, renew } from '../src/loans.js';
import { overdueList } from '../src/overdue.js';
import { memberSummary } from '../src/members.js';
import { monthlyReport } from '../src/report.js';
import { today } from '../src/dates.js';

const [command, ...args] = process.argv.slice(2);
const file = dataPath();

try {
  const data = load(file);
  switch (command) {
    case 'lend': {
      const loan = lend(data, args[0], args[1], args[2] ?? today());
      save(file, data);
      console.log(`Lent ${loan.book} to ${loan.card}, due ${loan.due}`);
      break;
    }
    case 'return': {
      const { loan, fine } = giveBack(data, args[0], args[1] ?? today());
      save(file, data);
      console.log(`Returned ${loan.book}${fine ? `, late fine ${fine}` : ''}`);
      break;
    }
    case 'renew': {
      const loan = renew(data, args[0], args[1] ?? today());
      save(file, data);
      console.log(`Renewed ${loan.book}, now due ${loan.due}`);
      break;
    }
    case 'overdue':
      console.log(overdueList(data, args[0] ?? today()));
      break;
    case 'member':
      console.log(memberSummary(data, args[0]));
      break;
    case 'report':
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(args[0] ?? '')) throw new Error('usage: report YYYY-MM');
      console.log(monthlyReport(data, args[0]));
      break;
    default:
      console.log('commands: lend, return, renew, overdue, member, report');
      process.exitCode = command ? 1 : 0;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
