import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

export interface StudioSceneStill {
  readonly hash: string;
  readonly ext: string;
  readonly atF: number;
  readonly revision: string;
}

/**
 * Renders one frame of one scene with the timeline capture path. The host registers the image and links it to the
 * scene only if the scene is still at `expected_revision`; otherwise it fails and nothing is published.
 */
export const studioSceneStill = (args: {
  project_id: string;
  client_id: string;
  scene_id: string;
  expected_revision: string;
  at_f: number;
}): Promise<StudioSceneStill> =>
  isBrowserPreview
    ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
    : invokeFinite<StudioSceneStill>('studio_scene_still', args);
