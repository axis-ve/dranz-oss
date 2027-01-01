import { createServer } from 'node:http';
import { handle } from './router.js';
import { sendError } from './respond.js';

export function makeServer(timetable) {
  return createServer((req, res) => {
    try {
      handle(timetable, req, res);
    } catch (error) {
      console.error(error);
      sendError(res, 500, 'something broke');
    }
  });
}
