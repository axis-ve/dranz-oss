import { readFile } from 'node:fs/promises';
import { toMinutes } from './time.js';
import { validate } from './validate.js';

export async function loadTimetable(file) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  validate(data);
  return data;
}

export function findStop(timetable, id) {
  return timetable.stops.find((stop) => stop.id === id);
}

export function findRoute(timetable, id) {
  return timetable.routes.find((route) => route.id === id);
}

export function routesAt(timetable, stopId) {
  return timetable.routes
    .filter((route) => route.trips.some((trip) => trip.calls.some(([stop]) => stop === stopId)))
    .map(({ id, name }) => ({ id, name }));
}

// Every time a bus leaves this stop on one kind of day, earliest first.
// The last call of a trip is an arrival, so it is not a departure.
export function departuresFrom(timetable, stopId, service) {
  const found = [];
  for (const route of timetable.routes) {
    for (const trip of route.trips) {
      if (trip.service !== service) continue;
      const end = trip.calls.at(-1)[0];
      for (const [stop, time] of trip.calls.slice(0, -1)) {
        if (stop !== stopId) continue;
        found.push({ time, route: route.id, to: findStop(timetable, end).name });
      }
    }
  }
  return found.sort((a, b) => toMinutes(a.time) - toMinutes(b.time) || a.route.localeCompare(b.route));
}
