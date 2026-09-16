import type { UsageCost } from '../model/view.js';

/** A token count that stays legible in a dense summary without losing its unit. */
export function formatUsageTokens(value: number): string {
  const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (safeValue >= 1_000_000) return `${formatCompact(safeValue / 1_000_000)}M`;
  if (safeValue >= 1_000) return `${formatCompact(safeValue / 1_000)}K`;
  return new Intl.NumberFormat().format(Math.round(safeValue));
}

function formatCompact(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value);
}

/** The visible amount deliberately leaves unknown cost as words, never as zero. */
export function formatUsageCost(cost: UsageCost): string {
  if (cost.state === 'unavailable' || cost.amount == null || !Number.isFinite(cost.amount)) return 'Cost unavailable';
  const amount = Math.max(0, cost.amount);
  if (cost.state === 'partial' && amount < 0.005) return 'Cost incomplete';
  try {
    const formatted = new Intl.NumberFormat(undefined, {
      style: 'currency', currency: cost.currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(amount);
    return cost.state === 'partial' ? `~${formatted}` : formatted;
  } catch {
    const fallback = `${amount.toFixed(2)} ${cost.currency}`;
    return cost.state === 'partial' ? `~${fallback}` : fallback;
  }
}

export function usageCostStateLabel(cost: UsageCost): string {
  switch (cost.state) {
    case 'reported': return 'Reported cost';
    case 'partial': return 'Partial cost';
    case 'unavailable': return 'Tokens recorded';
  }
}

/** One sentence of provenance, kept next to the number rather than hidden in a tooltip. */
export function usageCostDescription(cost: UsageCost): string {
  if (cost.detail) return cost.detail;
  switch (cost.state) {
    case 'reported': return 'Reported by this coding agent.';
    case 'partial': return 'Available for some sources. Other recorded usage cannot be priced yet.';
    case 'unavailable': return 'Tokens are recorded, but this source has no reliable cost data.';
  }
}
