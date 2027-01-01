export function formatMoney(pence) {
  return `£${(pence / 100).toFixed(2)}`;
}
