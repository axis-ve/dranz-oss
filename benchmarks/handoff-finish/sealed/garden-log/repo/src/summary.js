export function summarise(entries) {
  const beds = new Map();
  for (const entry of entries) {
    const bed = beds.get(entry.bed) ?? { bed: entry.bed, litres: 0, grams: 0 };
    bed.litres += entry.litres ?? 0;
    bed.grams += entry.grams ?? 0;
    beds.set(entry.bed, bed);
  }
  return [...beds.values()].sort((a, b) => a.bed.localeCompare(b.bed));
}
