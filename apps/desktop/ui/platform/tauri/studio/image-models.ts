import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** One image parameter the model accepts. Only enum values are offered to a person. */
export interface StudioImageParam { type: 'enum' | 'range' | 'boolean'; values: readonly string[]; default: string | null }
export interface StudioImageModel {
  ref: string;
  name: string;
  maker: string;
  featured: boolean;
  rank: number;
  blurb: string;
  modes: readonly string[];
  maxRefs: number;
  params: Readonly<Record<string, StudioImageParam>>;
  /** Exact decimal USD strings as the server sent them; empty means no price is known. */
  priceByResolution: Readonly<Record<string, string>>;
  /** `unavailable`: the server cannot price this model, so it shows no price and the server refuses a purchase. */
  priceEstimate: 'exact' | 'estimated' | 'unavailable';
  /** Upstream output rate in exact decimal USD when reported by the provider endpoint. */
  rateUsd?: string;
  /** Unit for `rateUsd` (`image`, `megapixel`, `token`, `request`) when reported by the provider endpoint. */
  rateUnit?: string;
}
export interface StudioImageCatalog {
  updatedAt: string;
  defaultRef: string | null;
  models: readonly StudioImageModel[];
}

const FAILED = "Couldn't load image models";
type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
function bad(): never { throw new Error(FAILED); }
const str = (value: unknown): string => typeof value === 'string' ? value : bad();
const ref = (value: unknown): string => typeof value === 'string' && value.length > 0 ? value : bad();
const strings = (value: unknown): string[] => Array.isArray(value) && value.every((item) => typeof item === 'string') ? value as string[] : bad();
const finite = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : bad();

function param(value: unknown): StudioImageParam {
  if (!isRec(value) || (value.type !== 'enum' && value.type !== 'range' && value.type !== 'boolean')) return bad();
  return {
    type: value.type,
    values: value.values === undefined ? [] : strings(value.values),
    default: value.default === undefined || value.default === '' ? null : str(value.default),
  };
}
function prices(value: unknown): Record<string, string> {
  if (!isRec(value)) return bad();
  return Object.fromEntries(Object.entries(value).map(([key, price]) => [key, str(price)]));
}
function model(value: unknown): StudioImageModel {
  if (!isRec(value) || !isRec(value.price) || !isRec(value.params)) return bad();
  const estimate = value.price.estimate;
  if (estimate !== 'exact' && estimate !== 'estimated' && estimate !== 'unavailable') return bad();
  const rateUsd = value.price.rate_usd === undefined || value.price.rate_usd === '' ? undefined : str(value.price.rate_usd);
  const rateUnit = value.price.rate_unit === undefined || value.price.rate_unit === '' ? undefined : str(value.price.rate_unit);
  return {
    ref: ref(value.ref), name: str(value.name), maker: str(value.maker),
    featured: value.featured === true, rank: finite(value.rank), blurb: str(value.blurb),
    modes: strings(value.modes), maxRefs: finite(value.max_refs),
    params: Object.fromEntries(Object.entries(value.params).map(([name, item]) => [name, param(item)])),
    priceByResolution: prices(value.price.by_resolution), priceEstimate: estimate,
    ...(rateUsd !== undefined ? { rateUsd } : {}),
    ...(rateUnit !== undefined ? { rateUnit } : {}),
  };
}

/** The only mapping from the server's snake_case catalog to the UI model; a malformed catalog is refused whole. */
export function parseImageCatalog(wire: unknown): StudioImageCatalog {
  if (!isRec(wire) || !Array.isArray(wire.models)) return bad();
  return {
    updatedAt: str(wire.updated_at),
    defaultRef: wire.default === '' ? null : ref(wire.default),
    models: wire.models.map(model),
  };
}

export const studioImageModels = async (options?: { refresh?: boolean }): Promise<StudioImageCatalog> => {
  if (isBrowserPreview) throw new Error('Canvases are unavailable in the browser preview.');
  return parseImageCatalog(
    await invokeFinite<unknown>('studio_image_models', options?.refresh ? { refresh: true } : {}),
  );
};
