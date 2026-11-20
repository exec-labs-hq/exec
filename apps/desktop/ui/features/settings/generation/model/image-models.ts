import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import type { StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';

type AnyModel = StudioImageModel | StudioMediaModel;

export interface ModelPriceBadge { label: string; description: string }

/** Strips a redundant leading `Maker: ` prefix when the remainder is non-empty. */
export function displayModelName(model: AnyModel): string {
  const raw = model.name.trim();
  const maker = model.maker.trim();
  if (maker.length > 0 && raw.toLowerCase().startsWith(`${maker.toLowerCase()}:`)) {
    const rest = raw.slice(maker.length + 1).trim();
    if (rest.length > 0) return rest;
  }
  return raw || model.ref;
}

/** Recommended models first (by rank), then the rest alphabetically by display name. */
export function orderedModels<T extends AnyModel>(models: readonly T[]): T[] {
  return [...models].sort((a, b) => Number(b.featured) - Number(a.featured)
    || (a.featured && b.featured ? a.rank - b.rank : 0)
    || displayModelName(a).localeCompare(displayModelName(b)));
}

/** Orders, filters by name or maker, and splits models into Recommended and More groups. */
export function partitionModels<T extends AnyModel>(models: readonly T[], query: string): {
  recommended: T[]; more: T[]; filtered: T[];
} {
  const ordered = orderedModels(models);
  const needle = query.trim().toLowerCase();
  const filtered = needle === ''
    ? ordered
    : ordered.filter((m) => `${displayModelName(m)} ${m.name} ${m.maker}`.toLowerCase().includes(needle));
  return { recommended: filtered.filter((m) => m.featured), more: filtered.filter((m) => !m.featured), filtered };
}

function parseUsd(raw: string | undefined): number | null {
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

function formatExactUsd(raw: string): string {
  const trimmed = raw.trim();
  const amount = parseUsd(trimmed);
  if (amount === null) return `$${trimmed}`;
  if (amount === 0) return '$0.00';
  if (/e/i.test(trimmed)) return formatUsd(amount);
  const dot = trimmed.indexOf('.');
  if (dot === -1) return amount >= 10 ? `$${amount}` : `$${amount.toFixed(2)}`;
  return trimmed.length - dot - 1 < 2 ? `$${amount.toFixed(2)}` : `$${trimmed}`;
}

function resolutionPrice(model: AnyModel): ModelPriceBadge | null {
  if (model.priceEstimate === 'unavailable') return null;
  const entries = Object.entries(model.priceByResolution)
    .map(([res, raw]) => ({ res, raw, amount: parseUsd(raw) }))
    .filter((item): item is { res: string; raw: string; amount: number } => item.amount !== null);
  if (entries.length === 0) return null;
  const def = model.params.resolution?.default;
  const picked = (def ? entries.find((e) => e.res === def) ?? entries.find((e) => e.res.toLowerCase() === def.toLowerCase()) : undefined)
    ?? entries.find((e) => e.res === '')
    ?? [...entries].sort((a, b) => a.amount - b.amount)[0]!;
  return { label: `${formatUsd(picked.amount)}/img`, description: `${formatExactUsd(picked.raw)} per image${picked.res ? ` (${picked.res})` : ''}` };
}

/** Compact pricing badge for a model row, preferring resolution price and falling back to upstream rate. */
export function modelPrice(model: AnyModel): ModelPriceBadge | null {
  const byRes = resolutionPrice(model);
  if (byRes) return byRes;
  const rate = parseUsd(model.rateUsd);
  if (rate === null || !model.rateUsd) return null;
  if (model.rateUnit === 'megapixel') return { label: `${formatUsd(rate)}/MP`, description: `${formatExactUsd(model.rateUsd)} per megapixel` };
  if (model.rateUnit === 'token') {
    const perMillion = Number((rate * 1_000_000).toPrecision(12));
    return { label: `${formatUsd(perMillion)}/1M tok`, description: `${formatUsd(perMillion)} per 1M output tokens` };
  }
  if (model.rateUnit === 'request') return { label: `${formatUsd(rate)}/req`, description: `${formatExactUsd(model.rateUsd)} per request` };
  return { label: `${formatUsd(rate)}/img`, description: `${formatExactUsd(model.rateUsd)} per image` };
}

/** The model a new canvas starts with: this device's choice while the catalog still lists it, else the catalog default. */
export function selectedRef(deviceDefault: string | null, models: readonly AnyModel[], catalogDefault: string | null): string | null {
  return deviceDefault !== null && models.some((model) => model.ref === deviceDefault) ? deviceDefault : catalogDefault;
}
