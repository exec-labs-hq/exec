/** Audio and video playback lease IPC client and `exec-studio://` URL builder (SL04). */
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const PROJECT_ID_PATTERN = /^cp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH_PATTERN = /^[0-9a-f]{40}$/;
const LEASE_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
const AV_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'm4a', 'mp3', 'wav', 'aac', 'aiff']);

export interface StudioMediaLease {
  readonly token: string;
  readonly expiresInMs: number;
}

export type StudioMediaLeasedTarget =
  | { readonly kind: 'original'; readonly ext: string }
  | { readonly kind: 'proxy' };

/** Mints a short-lived playback lease (60 s idle TTL) for an admitted project audio or video hash. */
export const studioMediaLease = (args: {
  project_id: string;
  hash: string;
}): Promise<StudioMediaLease> => {
  if (isBrowserPreview) {
    return Promise.reject(new Error('Canvases are unavailable in the browser preview.'));
  }
  if (!PROJECT_ID_PATTERN.test(args.project_id) || !HASH_PATTERN.test(args.hash)) {
    return Promise.reject(new Error('Canvas media lease reference is invalid.'));
  }
  return invokeFinite<StudioMediaLease>('studio_media_lease', {
    project_id: args.project_id,
    hash: args.hash,
  });
};

/** Builds a leased `exec-studio://` playback URL for `<video>` or `<audio>` elements. */
export function studioMediaLeasedSource(
  projectId: string,
  hash: string,
  target: StudioMediaLeasedTarget,
  token: string,
): string | null {
  if (
    !PROJECT_ID_PATTERN.test(projectId)
    || !HASH_PATTERN.test(hash)
    || !LEASE_TOKEN_PATTERN.test(token)
  ) {
    return null;
  }
  const encodedProject = encodeURIComponent(projectId);
  if (target.kind === 'proxy') {
    return `exec-studio://${encodedProject}/derived/${hash}/proxy-v1.mp4?lease=${token}`;
  }
  if (!AV_EXTENSIONS.has(target.ext)) {
    return null;
  }
  return `exec-studio://${encodedProject}/${hash}.${target.ext}?lease=${token}`;
}
