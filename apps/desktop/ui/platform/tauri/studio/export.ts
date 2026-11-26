/** Video export IPC wrappers, viewer handle URL builder, and `studio://export` types (SL15). */
import { invokeFinite } from '../client.js';
import type { ServiceError } from '../operations.js';
import { isBrowserPreview } from '../runtime.js';

const UNAVAILABLE = 'Canvases are unavailable in the browser preview.';
const PROJECT_ID_PATTERN = /^cp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const VIEWER_HANDLE_PATTERN = /^[0-9a-f]{64}$/;
const VALID_FPS = new Set([24, 25, 30, 60]);
const VALID_PRESETS = new Set(['project', '1080p', '4k', '720p']);

export type StudioExportFps = 24 | 25 | 30 | 60;
export type StudioExportQuality = 'standard' | 'draft';
export type StudioExportSize =
  | 'project'
  | '1080p'
  | '4k'
  | '720p'
  | { readonly width: number; readonly height: number };

export type StudioExportState =
  | 'idle'
  | 'preparing'
  | 'capturing'
  | 'encoding'
  | 'verifying'
  | 'saving'
  | 'done'
  | 'cancelling'
  | 'cancelled'
  | 'failed';

export type StudioExportErrorCode =
  | 'busy'
  | 'agent_busy'
  | 'invalid_request'
  | 'path_denied'
  | 'unsupported_format'
  | 'no_video_track'
  | 'corrupt_media'
  | 'disk_full'
  | 'not_enough_memory'
  | 'webkit_failed'
  | 'export_failed'
  | 'cancelled'
  | 'timeout'
  | 'internal'
  | (string & {});

export interface StudioExportEstimate {
  readonly estSeconds: number;
  readonly estPeakMb: number;
  readonly motionSeconds: number;
  readonly bytes: number;
}

export interface StudioExportOutput {
  readonly handle: string;
  readonly projectId: string;
  readonly fileName: string;
  readonly bytes: number;
  readonly durationMs: number;
  readonly planHash: string;
  readonly loudness?: number;
}

export interface StudioExportError {
  readonly code: StudioExportErrorCode;
  readonly message: string;
  readonly stderrTail?: string;
}

export interface StudioExportStatus {
  readonly state: StudioExportState;
  readonly pct: number;
  readonly error?: StudioExportError;
  readonly output?: StudioExportOutput;
}

export interface StudioExportEvent extends StudioExportStatus {
  readonly jobId: string;
  readonly projectId?: string;
}

const CANONICAL_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  busy: 'An export is already running.',
  agent_busy: 'The agent is still editing the timeline.',
  not_enough_memory: 'Not enough free memory to export. Close other apps and try again.',
  disk_full: 'Not enough free space to save the video.',
  internal: 'The video could not be saved. Try again.',
};

function withExportCopy<T>(promise: Promise<T>): Promise<T> {
  return promise.catch((err: unknown) => {
    if (err && typeof err === 'object' && 'code' in err) {
      const code = String((err as ServiceError).code);
      const copy = CANONICAL_ERROR_MESSAGES[code];
      if (copy) throw { ...(err as ServiceError), message: copy };
    }
    throw err;
  });
}

function validSize(size: StudioExportSize): boolean {
  if (typeof size === 'string') return VALID_PRESETS.has(size);
  return (
    typeof size === 'object'
    && size !== null
    && Number.isInteger(size.width)
    && Number.isInteger(size.height)
    && size.width >= 240
    && size.width <= 3840
    && size.height >= 240
    && size.height <= 3840
  );
}

export function studioExportViewerSource(projectId: string, handle: string): string | null {
  if (!PROJECT_ID_PATTERN.test(projectId) || !VIEWER_HANDLE_PATTERN.test(handle)) {
    return null;
  }
  return `exec-studio://${encodeURIComponent(projectId)}/export/${handle}.mp4`;
}

export const studioExportEstimate = (args: {
  project_id: string;
  size: StudioExportSize;
  fps: StudioExportFps;
  quality: StudioExportQuality;
}): Promise<StudioExportEstimate> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (!PROJECT_ID_PATTERN.test(args.project_id) || !validSize(args.size) || !VALID_FPS.has(args.fps)) {
    return Promise.reject(new Error('Export estimate arguments are invalid.'));
  }
  return withExportCopy(invokeFinite<StudioExportEstimate>('studio_export_estimate', args));
};

export const studioExportStart = (args: {
  project_id: string;
  client_id: string;
  size: StudioExportSize;
  fps: StudioExportFps;
  quality: StudioExportQuality;
  name?: string;
  folder?: string;
}): Promise<{ jobId: string }> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (
    !PROJECT_ID_PATTERN.test(args.project_id)
    || !args.client_id
    || !validSize(args.size)
    || !VALID_FPS.has(args.fps)
  ) {
    return Promise.reject(new Error('Export start arguments are invalid.'));
  }
  const payload: Record<string, unknown> = {
    project_id: args.project_id,
    client_id: args.client_id,
    size: args.size,
    fps: args.fps,
    quality: args.quality,
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.folder !== undefined ? { folder: args.folder } : {}),
  };
  return withExportCopy(invokeFinite<{ jobId: string }>('studio_export_start', payload));
};

export const studioExportCancel = (args: { job_id: string }): Promise<Record<string, never>> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (!JOB_ID_PATTERN.test(args.job_id)) {
    return Promise.reject(new Error('Export job id is invalid.'));
  }
  return withExportCopy(invokeFinite<Record<string, never>>('studio_export_cancel', args));
};

export const studioExportStatus = (args: { job_id: string }): Promise<StudioExportStatus> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (!JOB_ID_PATTERN.test(args.job_id)) {
    return Promise.reject(new Error('Export job id is invalid.'));
  }
  return withExportCopy(invokeFinite<StudioExportStatus>('studio_export_status', args));
};

export const studioExportReveal = (args: { job_id: string }): Promise<Record<string, never>> => {
  if (isBrowserPreview) return Promise.reject(new Error(UNAVAILABLE));
  if (!JOB_ID_PATTERN.test(args.job_id)) {
    return Promise.reject(new Error('Export job id is invalid.'));
  }
  return withExportCopy(invokeFinite<Record<string, never>>('studio_export_reveal', args));
};
