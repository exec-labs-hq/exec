import { invokeFinite } from '../client.js';
import type { ServiceError } from '../operations.js';
import { isBrowserPreview } from '../runtime.js';
export interface MotionGuide {
  markdown: string;
  width: number;
  height: number;
  durationSeconds: number;
  stages: ReadonlyArray<{ start: number; end: number; label: string; status: string }>;
  demos: ReadonlyArray<{ id: string; src: string; duration: number; status: string }>;
  assets: ReadonlyArray<{ path: string }>;
}
export interface MotionImportPlanPlacement {
  id: string;
  name: string;
  kind: 'composition' | 'root_overlay';
  sourcePath: string;
  startSeconds: number;
  durationSeconds: number;
  sourceInSeconds: number;
  trackIndex: number;
  sharedSource: boolean;
  beatsCount: number;
}

export interface MotionImportPlanSoundtrack {
  id: string;
  path: string;
  startSeconds: number;
  durationSeconds: number;
  volume: number;
}

export interface MotionImportPlanControl {
  key: string;
  label: string;
  type: string;
  scope: 'shared' | 'instance';
}

export interface MotionImportPlanUnboundControl {
  key: string;
  label: string;
  type: string;
}

export interface MotionImportPlanWarning {
  code: string;
  message: string;
  sceneId?: string;
  relativePath?: string;
}

export interface MotionImportPlan {
  title: string;
  snapshotHash: string;
  canvas: { width: number; height: number; fps: number; durationSeconds: number };
  placements: ReadonlyArray<MotionImportPlanPlacement>;
  soundtracks: ReadonlyArray<MotionImportPlanSoundtrack>;
  controls: ReadonlyArray<MotionImportPlanControl>;
  unboundControls: ReadonlyArray<MotionImportPlanUnboundControl>;
  beatsCount: number;
  warnings: ReadonlyArray<MotionImportPlanWarning>;
  renderedFallback?: { relativePath: string };
}

export type MotionImportInspectResult =
  | { kind: 'plan'; plan: MotionImportPlan }
  | { kind: 'guide'; guide: MotionGuide }
  | MotionImportFallbackError;

/** A typed failure that still names a rendered video the user can import instead. Other errors reject. */
export interface MotionImportFallbackError {
  kind: 'error';
  error: ServiceError;
  renderedFallback: { relativePath: string };
}

export type MotionImportResult =
  | { kind: 'project'; projectId: string; slug: string; title: string }
  | { kind: 'guide'; guide: MotionGuide }
  | MotionImportFallbackError;

export interface MotionImportOptions {
  requestId?: string;
  /** Plan mode only. Never sent together with `renderedClip`. */
  expectedSnapshotHash?: string;
  /** Rendered mode: relative path from the plan or typed failure. */
  renderedClip?: string;
}

/** Preflights a picked motion folder into a review plan or a read-only guide. */
export const inspectMotionFolder = (threadId: string, sourceFolder: string): Promise<MotionImportInspectResult> =>
  isBrowserPreview
    ? Promise.reject(new Error('Videos are unavailable in the browser preview.'))
    : invokeFinite<MotionImportInspectResult>('studio_motion_import_inspect', {
        thread_id: threadId,
        source_folder: sourceFolder,
      });

/** Imports a motion folder into the thread's workspace, as a project or a read-only guide. */
export const importMotionFolder = (
  threadId: string,
  sourceFolder: string,
  options?: MotionImportOptions,
): Promise<MotionImportResult> =>
  isBrowserPreview
    ? Promise.reject(new Error('Videos are unavailable in the browser preview.'))
    : invokeFinite<MotionImportResult>('studio_motion_import', {
        thread_id: threadId,
        source_folder: sourceFolder,
        ...(options?.requestId ? { request_id: options.requestId } : {}),
        ...(options?.renderedClip
          ? { rendered_clip: options.renderedClip }
          : options?.expectedSnapshotHash ? { expected_snapshot_hash: options.expectedSnapshotHash } : {}),
      });
