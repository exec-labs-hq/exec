import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import type { MediaCatalogKind } from './media-models.js';

const FAILED = "Couldn't load the default model";

function parse(wire: unknown): string | null {
  if (typeof wire !== 'object' || wire === null || Array.isArray(wire)) {
    throw new Error(FAILED);
  }
  const model = (wire as Record<string, unknown>).model;
  if (model === null || (typeof model === 'string' && model.length > 0)) {
    return model;
  }
  throw new Error(FAILED);
}

export async function studioMediaDefault(kind: MediaCatalogKind): Promise<string | null> {
  if (isBrowserPreview) throw new Error('Canvases are unavailable in the browser preview.');
  return parse(await invokeFinite<unknown>('studio_media_default', { kind }));
}

export async function studioMediaDefaultSet(
  kind: MediaCatalogKind,
  model: string | null,
): Promise<string | null> {
  if (isBrowserPreview) throw new Error('Canvases are unavailable in the browser preview.');
  return parse(await invokeFinite<unknown>('studio_media_default_set', { kind, model }));
}
