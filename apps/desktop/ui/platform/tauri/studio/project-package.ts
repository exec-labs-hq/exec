import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

export interface StudioVideoPackage {
  readonly folderName: string;
  readonly snapshotHash: string;
  readonly durationFrames: number;
  readonly fps: number;
}

export function studioVideoPackage(args: {
  readonly project_id: string;
  readonly client_id: string;
  readonly folder?: string;
}): Promise<StudioVideoPackage> {
  if (isBrowserPreview) return Promise.reject(new Error('Project folders are saved in Exec.'));
  return invokeFinite<StudioVideoPackage>('studio_video_package', args);
}
