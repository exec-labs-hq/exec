import type { ProjectDoc } from '@exec-studio/sync';
import type {
  MediaCatalogKind,
  StudioMediaModel,
  StudioMediaParam,
} from '../../../../platform/tauri/studio/media-models.js';

const MAX_REF = 256;
const MAX_TEXT = 500;
const IMAGE_ENUMS = ['resolution', 'aspect_ratio', 'quality'] as const;

export type MediaParamValue = string | number | boolean;
export type ChipSetting = MediaParamValue | 'auto';
export type PersonChipMap = Readonly<Record<string, ChipSetting | undefined>>;

export interface MediaSettings {
  model: string | null;
  params: Record<string, MediaParamValue>;
}

const isRec = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isBoundedStr = (value: unknown, max = MAX_REF): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= max;

export function parseCatalogDefault(spec: StudioMediaParam): MediaParamValue | undefined {
  if (spec.default === null || spec.default === '') return undefined;
  if (spec.type === 'boolean') {
    if (spec.default === 'true') return true;
    if (spec.default === 'false') return false;
    return undefined;
  }
  if (spec.type === 'range') {
    const parsed = Number(spec.default);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return spec.default;
}

export function isValueValidForParam(
  spec: StudioMediaParam | undefined,
  value: unknown,
): value is MediaParamValue {
  if (!spec) return false;
  if (spec.type === 'enum') {
    return typeof value === 'string' && spec.values.includes(value);
  }
  if (spec.type === 'boolean') {
    return typeof value === 'boolean';
  }
  if (spec.type === 'range') {
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (spec.min === undefined || value >= spec.min) &&
      (spec.max === undefined || value <= spec.max)
    );
  }
  return isBoundedStr(value, MAX_TEXT);
}

/**
 * Pure read of per-kind project settings. Migrates legacy flat `{ model, params }`
 * in-memory when `kind === 'image'` without mutating `project.doc`.
 */
export function readMediaSettings(
  project: ProjectDoc,
  kind: MediaCatalogKind = 'image',
): MediaSettings {
  const rawModels = project.settings.get('models');
  const rawParams = project.settings.get('params');

  let rawModel: unknown;
  let storedParams: Record<string, unknown> | null = null;

  if (isRec(rawModels)) {
    rawModel = rawModels[kind];
  } else if (kind === 'image' && rawModels === undefined) {
    rawModel = project.settings.get('model');
  }

  if (isRec(rawParams)) {
    if (Object.hasOwn(rawParams, kind)) {
      storedParams = isRec(rawParams[kind]) ? rawParams[kind] : null;
    } else if (kind === 'image' && rawModels === undefined) {
      storedParams = rawParams;
    }
  }

  const params: Record<string, MediaParamValue> = {};
  if (storedParams) {
    if (kind === 'image') {
      for (const key of IMAGE_ENUMS) {
        if (isBoundedStr(storedParams[key])) params[key] = storedParams[key];
      }
      if (typeof storedParams.seed === 'number' && Number.isSafeInteger(storedParams.seed)) {
        params.seed = storedParams.seed;
      }
    } else {
      for (const [key, value] of Object.entries(storedParams)) {
        if (!key || key.length > 64) continue;
        if (isBoundedStr(value, MAX_TEXT)) params[key] = value;
        else if (typeof value === 'number' && Number.isFinite(value)) params[key] = value;
        else if (typeof value === 'boolean') params[key] = value;
      }
    }
  }

  return {
    model: isBoundedStr(rawModel) ? rawModel : null,
    params,
  };
}

/** Drops parameter values unsupported by `model` without inventing substitutes. */
export function paramsForMediaModel(
  params: Readonly<Record<string, MediaParamValue | undefined>>,
  model: StudioMediaModel,
): Record<string, MediaParamValue> {
  const next: Record<string, MediaParamValue> = {};
  for (const [key, spec] of Object.entries(model.params)) {
    const candidate = params[key];
    if (isValueValidForParam(spec, candidate)) {
      next[key] = candidate;
    }
  }
  if (
    model.kind === 'image' &&
    typeof params.seed === 'number' &&
    Number.isSafeInteger(params.seed)
  ) {
    next.seed = params.seed;
  }
  return next;
}

/**
 * 4-level option precedence:
 * 1. Concrete person chip (`setByPerson` includes key) -> wins for both person and agent runs.
 * 2. Explicit `'auto'` chip -> agent run uses `agent -> saved -> default`; person run uses `default`.
 * 3. Untouched (`undefined`) -> `agent -> saved -> default`.
 */
export function resolveEffectiveParams(input: {
  model: StudioMediaModel;
  personChips?: PersonChipMap;
  agentParams?: Readonly<Record<string, MediaParamValue | undefined>>;
  savedParams?: Readonly<Record<string, MediaParamValue | undefined>>;
  actor: 'person' | 'agent';
}): {
  params: Record<string, MediaParamValue>;
  setByPerson: string[];
} {
  const { model, personChips = {}, agentParams = {}, savedParams = {}, actor } = input;
  const params: Record<string, MediaParamValue> = {};
  const setByPerson: string[] = [];

  for (const [key, spec] of Object.entries(model.params)) {
    const chip = personChips[key];
    const validAgent = isValueValidForParam(spec, agentParams[key]) ? agentParams[key] : undefined;
    const validSaved = isValueValidForParam(spec, savedParams[key]) ? savedParams[key] : undefined;
    const fallbackDefault = parseCatalogDefault(spec);

    if (chip !== undefined && chip !== 'auto' && isValueValidForParam(spec, chip)) {
      params[key] = chip;
      setByPerson.push(key);
      continue;
    }
    if (chip === 'auto') {
      const chosen =
        actor === 'agent'
          ? (validAgent ?? validSaved ?? fallbackDefault)
          : fallbackDefault;
      if (chosen !== undefined && isValueValidForParam(spec, chosen)) {
        params[key] = chosen;
      }
      continue;
    }
    const chosen =
      actor === 'agent'
        ? (validAgent ?? validSaved ?? fallbackDefault)
        : (validSaved ?? fallbackDefault);
    if (chosen !== undefined && isValueValidForParam(spec, chosen)) {
      params[key] = chosen;
    }
  }

  return { params, setByPerson };
}
