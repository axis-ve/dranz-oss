import { fileURLToPath } from 'node:url';
import { makeServer } from '../src/server.js';
import { loadTimetable } from '../src/timetable.js';

const file = process.env.TIMETABLE ?? fileURLToPath(new URL('../data/timetable.json', import.meta.url));
const port = Number(process.env.PORT ?? 8080);

const server = makeServer(await loadTimetable(file));
server.listen(port, () => console.log(`timetable on http://localhost:${server.address().port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
