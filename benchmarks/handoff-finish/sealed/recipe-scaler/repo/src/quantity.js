export const QUANTITY = String.raw`\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?`;

export function parseQuantity(text) {
  let total = 0;
  for (const part of text.trim().split(/\s+/)) {
    const [top, bottom] = part.split('/').map(Number);
    total += bottom ? top / bottom : top;
  }
  return total;
}

const FRACTIONS = [[0.25, '1/4'], [1 / 3, '1/3'], [0.5, '1/2'], [2 / 3, '2/3'], [0.75, '3/4']];

export function formatQuantity(value) {
  const whole = Math.floor(value + 1e-9);
  const rest = value - whole;
  if (rest < 0.01) return String(whole);
  const match = FRACTIONS.find(([size]) => Math.abs(rest - size) < 0.02);
  if (!match) return String(Number(value.toFixed(2)));
  return whole ? `${whole} ${match[1]}` : match[1];
}
