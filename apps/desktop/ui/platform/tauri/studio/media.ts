import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import type { StudioFileOperationStart } from './file-operation.js';
import {
  STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES,
  type StudioMediaDeriveStatusResult,
} from './media-derived.js';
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

/** Starts native media import. Timeline imports register assets without creating canvas nodes. */
export const studioMediaImport = (args: {
  project_id: string;
  client_id: string;
  source: 'dialog' | 'clipboard' | 'drop';
  drop_token?: string;
} & (
  | { destination: 'timeline'; at?: never; fill_node_id?: never }
  | { destination?: never; at?: { x: number; y: number }; fill_node_id?: string }
)): Promise<StudioFileOperationStart> => isBrowserPreview
  ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
  : invokeFinite<StudioFileOperationStart>('studio_media_import', args);

/** Queries derive readiness for up to 64 media hashes in one project. */
export const studioMediaDeriveStatus = (args: {
  project_id: string;
  hashes: string[];
}): Promise<StudioMediaDeriveStatusResult> => {
  if (isBrowserPreview) {
    return Promise.reject(new Error('Canvases are unavailable in the browser preview.'));
  }
  if (args.hashes.length > STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES) {
    return Promise.reject(new Error('Too many media hashes requested at once.'));
  }
  return invokeFinite<StudioMediaDeriveStatusResult>('studio_media_derive_status', args);
};

export { mediaRangeFetch, studioMediaRangeSource, type MediaRange, type MediaRangeArgs } from './media-range.js';
export {
  STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES,
  fetchDerivedMediaImage,
  studioMediaDerivedSource,
  type FetchDerivedImageArgs,
  type StudioDeriveRecipe,
  type StudioDeriveState,
  type StudioDerivedEvent,
  type StudioDerivedFile,
  type StudioDerivedImageFile,
  type StudioMediaDeriveEntry,
  type StudioMediaDeriveStatusResult,
} from './media-derived.js';
export {
  studioMediaLease,
  studioMediaLeasedSource,
  type StudioMediaLease,
  type StudioMediaLeasedTarget,
} from './media-lease.js';
export {
  BoundedMotionHtmlCache,
  DEFAULT_MOTION_CACHE_MAX_BYTES,
  MAX_MOTION_BLOB_BYTES,
  fetchMotionBlobHtml,
  studioMotion3dBridgeSource,
  studioMotion3dModelSource,
  studioMotionBlobSource,
  studioMotionFontSource,
  type FetchMotionBlobArgs,
} from './media-motion.js';
