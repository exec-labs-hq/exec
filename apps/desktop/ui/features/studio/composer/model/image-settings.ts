import type { ProjectDoc } from '@exec-studio/sync';
import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';

const MAX_REF = 256;
const ENUMS = ['resolution', 'aspect_ratio', 'quality'] as const;

export interface ImageParams { resolution?: string; aspect_ratio?: string; quality?: string; seed?: number }
export interface ImageSettings { model: string | null; params: ImageParams }

const rec = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
const bounded = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= MAX_REF;

/** The project's saved image model and parameters: a malformed model is none, malformed params drop individually. */
export function readImageSettings(project: ProjectDoc): ImageSettings {
  const model = rec(project.settings.get('models'))?.image;
  const stored = rec(rec(project.settings.get('params'))?.image) ?? {};
  const params: ImageParams = {};
  for (const key of ENUMS) if (bounded(stored[key])) params[key] = stored[key];
  if (typeof stored.seed === 'number' && Number.isSafeInteger(stored.seed)) params.seed = stored.seed;
  return { model: bounded(model) ? model : null, params };
}

/** Saved params a new model cannot take are dropped; nothing is substituted. */
export function paramsForModel(params: ImageParams, model: StudioImageModel): ImageParams {
  const next: ImageParams = {};
  for (const key of ENUMS) {
    const value = params[key];
    if (value !== undefined && model.params[key]?.type === 'enum' && model.params[key].values.includes(value)) next[key] = value;
  }
  if (params.seed !== undefined) next.seed = params.seed;
  return next;
}
