export interface ModelPriceBadge { label: string; description: string }

export function parseUsd(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const FMT_SUB_DOLLAR = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3, useGrouping: false });
const FMT_SUB_CENT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false });
const FMT_MICRO = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 2, useGrouping: false });

export function formatUsd(value: number): string {
  if (value === 0) return '$0.00';
  if (value >= 10) return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2).replace(/\.?0+$/, (m) => (m.length === 3 ? '' : m))}`;
  if (value >= 0.01) return `$${FMT_SUB_DOLLAR.format(value)}`;
  if (value >= 0.0001) return `$${FMT_SUB_CENT.format(value)}`;
  return `$${FMT_MICRO.format(value)}`;
}

export function formatExactUsd(raw: string): string {
  const trimmed = raw.trim();
  const amount = parseUsd(trimmed);
  if (amount === null) return `$${trimmed}`;
  if (amount === 0) return '$0.00';
  if (/e/i.test(trimmed)) return formatUsd(amount);
  const dot = trimmed.indexOf('.');
  if (dot === -1) return amount >= 10 ? `$${amount}` : `$${amount.toFixed(2)}`;
  return trimmed.length - dot - 1 < 2 ? `$${amount.toFixed(2)}` : `$${trimmed}`;
}
