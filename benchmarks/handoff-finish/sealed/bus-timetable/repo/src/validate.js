import { toMinutes } from './time.js';

const SERVICES = new Set(['weekday', 'saturday', 'sunday']);

export function validate(data) {
  if (!Array.isArray(data?.stops) || !Array.isArray(data?.routes)) {
    throw new Error('timetable needs "stops" and "routes"');
  }
  const stops = new Set(data.stops.map((stop) => stop.id));
  if (stops.size !== data.stops.length) throw new Error('two stops share an id');
  for (const route of data.routes) {
    for (const trip of route.trips) {
      if (!SERVICES.has(trip.service)) throw new Error(`route ${route.id}: unknown service ${trip.service}`);
      let last = -1;
      for (const [stop, time] of trip.calls) {
        if (!stops.has(stop)) throw new Error(`route ${route.id}: unknown stop ${stop}`);
        const minutes = toMinutes(time);
        if (minutes < last) throw new Error(`route ${route.id}: times go backwards at ${stop} ${time}`);
        last = minutes;
      }
    }
  }
}
