export function parseAmount(text) {
  const match = /^€?\s*(\d+)(?:[.,](\d{1,2}))?$/.exec(String(text ?? '').trim());
  if (!match) throw new Error(`not an amount: ${text}`);
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (cents === 0) throw new Error('amount must be more than zero');
  return cents;
}

export function formatMoney(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}€${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
