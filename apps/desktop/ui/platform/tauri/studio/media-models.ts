import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

export type MediaCatalogKind = 'image' | 'music' | 'voice' | 'sfx' | 'transcribe';
export type AudioGenerationKind = 'music' | 'voice' | 'sfx';

export interface StudioMediaParam {
  type: 'enum' | 'range' | 'boolean' | 'text';
  values: readonly string[];
  default: string | null;
  min?: number;
  max?: number;
}

export interface StudioMediaModel {
  ref: string;
  name: string;
  maker: string;
  kind?: MediaCatalogKind;
  experimental?: boolean;
  featured: boolean;
  rank: number;
  blurb: string;
  modes: readonly string[];
  maxRefs: number;
  params: Readonly<Record<string, StudioMediaParam>>;
  priceByResolution: Readonly<Record<string, string>>;
  priceEstimate: 'exact' | 'estimated' | 'unavailable';
  rateUsd?: string;
  rateUnit?: string;
}

export interface StudioMediaCatalog {
  updatedAt: string;
  defaultRef: string | null;
  models: readonly StudioMediaModel[];
}

const FAILED = "Couldn't load models";
type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function bad(): never {
  throw new Error(FAILED);
}

const str = (value: unknown): string => (typeof value === 'string' ? value : bad());
const ref = (value: unknown): string =>
  typeof value === 'string' && value.length > 0 ? value : bad();
const strings = (value: unknown): string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? (value as string[])
    : bad();
const finite = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : bad();
const optFinite = (value: unknown): number | undefined =>
  value === undefined ? undefined : finite(value);

function isCatalogKind(value: unknown): value is MediaCatalogKind {
  return (
    value === 'image' ||
    value === 'music' ||
    value === 'voice' ||
    value === 'sfx' ||
    value === 'transcribe'
  );
}

function parseParam(value: unknown): StudioMediaParam {
  if (
    !isRec(value) ||
    (value.type !== 'enum' &&
      value.type !== 'range' &&
      value.type !== 'boolean' &&
      value.type !== 'text')
  ) {
    return bad();
  }
  const min = optFinite(value.min);
  const max = optFinite(value.max);
  return {
    type: value.type,
    values: value.values === undefined ? [] : strings(value.values),
    default: value.default === undefined || value.default === '' ? null : str(value.default),
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
  };
}

function parsePrices(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!isRec(value)) return bad();
  return Object.fromEntries(
    Object.entries(value).map(([key, price]) => [key, str(price)]),
  );
}

function parseModel(value: unknown): StudioMediaModel {
  if (!isRec(value) || !isRec(value.price) || !isRec(value.params)) return bad();
  const estimate = value.price.estimate;
  if (estimate !== 'exact' && estimate !== 'estimated' && estimate !== 'unavailable') {
    return bad();
  }
  const rateUsd =
    value.price.rate_usd === undefined || value.price.rate_usd === ''
      ? undefined
      : str(value.price.rate_usd);
  const rateUnit =
    value.price.rate_unit === undefined || value.price.rate_unit === ''
      ? undefined
      : str(value.price.rate_unit);
  return {
    ref: ref(value.ref),
    name: str(value.name),
    maker: str(value.maker),
    ...(isCatalogKind(value.kind) ? { kind: value.kind } : {}),
    ...(value.experimental === true ? { experimental: true } : {}),
    featured: value.featured === true,
    rank: finite(value.rank),
    blurb: value.blurb === undefined ? '' : str(value.blurb),
    modes: value.modes === undefined ? [] : strings(value.modes),
    maxRefs: value.max_refs === undefined ? 0 : finite(value.max_refs),
    params: Object.fromEntries(
      Object.entries(value.params).map(([name, item]) => [name, parseParam(item)]),
    ),
    priceByResolution: parsePrices(value.price.by_resolution),
    priceEstimate: estimate,
    ...(rateUsd !== undefined ? { rateUsd } : {}),
    ...(rateUnit !== undefined ? { rateUnit } : {}),
  };
}

export function parseMediaCatalog(wire: unknown): StudioMediaCatalog {
  if (!isRec(wire) || !Array.isArray(wire.models)) return bad();
  return {
    updatedAt: str(wire.updated_at),
    defaultRef: wire.default === undefined || wire.default === '' ? null : ref(wire.default),
    models: wire.models.map(parseModel),
  };
}

export const studioMediaModels = async (
  kind: MediaCatalogKind,
  options?: { refresh?: boolean },
): Promise<StudioMediaCatalog> => {
  if (isBrowserPreview) throw new Error('Canvases are unavailable in the browser preview.');
  return parseMediaCatalog(
    await invokeFinite<unknown>('studio_media_models', {
      kind,
      ...(options?.refresh ? { refresh: true } : {}),
    }),
  );
};
