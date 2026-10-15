import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import type { StudioFontFamily } from './contracts.js';

function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return isBrowserPreview
    ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
    : invokeFinite<T>(command, args);
}

export const studioFontsList = () =>
  call<{ families: readonly StudioFontFamily[] }>('studio_fonts_list', {});
export const studioFontBytes = (args: { font_id: string }) =>
  call<{ bytes: string }>('studio_font_bytes', args);
