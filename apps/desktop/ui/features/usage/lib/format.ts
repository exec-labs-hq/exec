function compact(value: number, unit: string): string {
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value)}${unit}`;
}

/** `1.2B`, `340M`, `12.5K`, `842`. */
export function formatTokens(value: number): string {
  const tokens = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (tokens >= 1e9) return compact(tokens / 1e9, 'B');
  if (tokens >= 1e6) return compact(tokens / 1e6, 'M');
  if (tokens >= 1e3) return compact(tokens / 1e3, 'K');
  return String(Math.round(tokens));
}

/**
 * USD. `lowerBound` appends `+` when some tokens had no known price, so a low
 * figure is never read as the whole cost.
 */
export function formatCost(usd: number, lowerBound = false): string {
  const cost = Number.isFinite(usd) ? Math.max(0, usd) : 0;
  const suffix = lowerBound ? '+' : '';
  if (cost > 0 && cost < 0.01) return `<$0.01${suffix}`;
  if (cost >= 10_000) return `$${compact(cost / 1e3, 'K')}${suffix}`;
  return `${new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cost >= 100 ? 0 : 2,
    maximumFractionDigits: cost >= 100 ? 0 : 2,
  }).format(cost)}${suffix}`;
}

/** `Oct 6` for a `YYYY-MM-DD` local day. */
export function formatDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return day;
  return new Date(year, month - 1, date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Whole percent, never `0%` for something that exists. */
export function formatShare(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return '0%';
  const percent = (part / whole) * 100;
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`;
}
