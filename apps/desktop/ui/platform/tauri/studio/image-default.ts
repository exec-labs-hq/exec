import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const FAILED = "Couldn't load the default image model";

/** `{model}` exactly: a ref or null. Anything else is refused whole, never read as "no default". */
function parse(wire: unknown): string | null {
  if (typeof wire !== 'object' || wire === null || Array.isArray(wire)) throw new Error(FAILED);
  const model = (wire as Record<string, unknown>).model;
  if (model === null || (typeof model === 'string' && model.length > 0)) return model;
  throw new Error(FAILED);
}

/** This device's default image model for new canvases, or null when none is chosen. */
export async function studioImageDefault(): Promise<string | null> {
  if (isBrowserPreview) throw new Error('Canvases are unavailable in the browser preview.');
  return parse(await invokeFinite<unknown>('studio_image_default', {}));
}

/** Saves a model the catalog offers, or clears the choice with null. Resolves to what is now saved. */
export async function studioImageDefaultSet(model: string | null): Promise<string | null> {
  if (isBrowserPreview) throw new Error('Canvases are unavailable in the browser preview.');
  return parse(await invokeFinite<unknown>('studio_image_default_set', { model }));
}
