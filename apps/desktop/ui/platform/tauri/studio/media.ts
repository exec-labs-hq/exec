import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import type { StudioFileOperationStart } from './file-operation.js';
import { studioMediaRangeSource } from './media-range.js';

/** Local preview references belong to the platform driver, never the feature; they share the range source's validation. */
export function studioMediaPreviewSource(projectId: string, hash: string, ext: 'png' | 'jpg' | 'jpeg' | 'webp' | 'gif'): string | null {
  return studioMediaRangeSource(projectId, hash, ext);
}
export const studioMediaReplace = (args: {
  project_id: string;
  client_id: string;
  replace: { nodeId: string; fillIndex: number; expectedHash: string };
}): Promise<StudioFileOperationStart> => isBrowserPreview
  ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
  : invokeFinite<StudioFileOperationStart>('studio_media_import', {
    project_id: args.project_id, client_id: args.client_id, source: 'dialog', replace: args.replace,
  });

/** Starts the native image import. The dialog, clipboard and file reads stay native; no path crosses this boundary. */
export const studioMediaImport = (args: {
  project_id: string;
  client_id: string;
  source: 'dialog' | 'clipboard' | 'drop';
  drop_token?: string;
  at?: { x: number; y: number };
  fill_node_id?: string;
}): Promise<StudioFileOperationStart> => isBrowserPreview
  ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
  : invokeFinite<StudioFileOperationStart>('studio_media_import', args);

export { mediaRangeFetch, studioMediaRangeSource, type MediaRange, type MediaRangeArgs } from './media-range.js';
