import { findRoute, findStop, routesAt } from './timetable.js';
import { sendError, sendJson } from './respond.js';
import { parseMoment } from './time.js';

export function handle(timetable, req, res) {
  if (req.method !== 'GET') return sendError(res, 405, 'only GET');
  const url = new URL(req.url, 'http://localhost');
  const [first, id, extra, ...rest] = url.pathname.split('/').filter(Boolean);
  if (rest.length) return sendError(res, 404, 'not found');

  if (first === 'health' && !id) return sendJson(res, 200, { ok: true });

  if (first === 'stops') {
    if (!id) return sendJson(res, 200, { stops: timetable.stops });
    const stop = findStop(timetable, id);
    if (!stop) return sendError(res, 404, 'no such stop');
    if (!extra) return sendJson(res, 200, { ...stop, routes: routesAt(timetable, id) });
    if (extra === 'next') {
      const at = url.searchParams.get('at');
      if (at !== null && !parseMoment(at)) return sendError(res, 400, 'at must look like 2026-03-02T08:15');
      return sendError(res, 501, 'not written yet');
    }
  }

  if (first === 'routes' && !extra) {
    if (!id) return sendJson(res, 200, { routes: timetable.routes.map(({ id, name }) => ({ id, name })) });
    const route = findRoute(timetable, id);
    if (!route) return sendError(res, 404, 'no such route');
    return sendJson(res, 200, route);
  }

  return sendError(res, 404, 'not found');
}
