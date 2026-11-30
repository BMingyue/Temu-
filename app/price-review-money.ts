export function priceCents(value: unknown): number | null {
  const match = /^([0-9]+)(?:\.([0-9]{1,2}))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const cents = Number(match[1] + (match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function discountUnits(value: unknown): number | null {
  const match = /^0?\.([0-9]{1,4})$/.exec(String(value ?? '').trim());
  const units = match ? Number(match[1].padEnd(4, '0')) : 0;
  return units > 1000 && units <= 9900 ? units : null;
}

export function activityLineCents(bare: number | null, rate: unknown): number | null {
  const units = discountUnits(rate);
  if (!bare || !units) return null;
  const numerator = BigInt(units);
  const line = Number((BigInt(bare) * BigInt(10000) + numerator - BigInt(1)) / numerator);
  return Number.isSafeInteger(line) ? line : null;
}

export function centsText(cents: number | null | undefined) {
  if (cents == null) return '';
  const digits = String(cents).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}
