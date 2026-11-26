import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import type { StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';

import { audioRatePrice } from './audio-price.js';
import { formatExactUsd, formatUsd, parseUsd, type ModelPriceBadge } from './price-format.js';

export { formatUsd };
export type { ModelPriceBadge };

type AnyModel = StudioImageModel | StudioMediaModel;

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
  const audio = audioRatePrice(model, rate);
  if (audio) return audio;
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
