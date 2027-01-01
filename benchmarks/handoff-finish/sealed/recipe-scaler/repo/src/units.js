export const UNITS = {
  g: { kind: 'weight', size: 1 },
  kg: { kind: 'weight', size: 1000 },
  ml: { kind: 'volume', size: 1 },
  l: { kind: 'volume', size: 1000 },
  tsp: { kind: 'spoon', size: 1 },
  tbsp: { kind: 'spoon', size: 3 },
  pinch: { kind: 'pinch', size: 1 },
  clove: { kind: 'clove', size: 1 },
  cloves: { kind: 'clove', size: 1 },
  tin: { kind: 'tin', size: 1 },
  tins: { kind: 'tin', size: 1 },
};

export function toBase(quantity, unit) {
  return quantity * (UNITS[unit]?.size ?? 1);
}
