/** Shortens a name for a sentence. Both ends stay: the start of a path says where it is, the end what it is. */
export function brief(name: string, max = 60): string {
  if (name.length <= max) return name;
  const end = Math.ceil((max - 1) * 0.6);
  return `${name.slice(0, max - 1 - end)}…${name.slice(-end)}`;
}
