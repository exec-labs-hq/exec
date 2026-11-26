import type { SceneEdit, StoryboardEdit } from 'exec-video/model';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

export const STUDIO_TIMELINE_EDIT_MAX_OPS = 64;

export type TimelineTrackKind =
  | 'video'
  | 'overlay'
  | 'motion'
  | 'music'
  | 'voice'
  | 'sfx'
  | 'caption';

export type TimelineFps = 24 | 25 | 30 | 60;

export type TimelineSourceRef = {
  hash: string;
  ext: string;
  durationMs?: number;
  w?: number;
  h?: number;
  fps?: number;
  hasAudio?: boolean;
  node?: string;
};

export type TimelineTransition = {
  kind: 'dissolve' | 'fade-black' | 'wipe-left' | 'wipe-right' | 'slide-left' | 'slide-right';
  frames: number;
};

export type TimelineStillMotion = 'none' | 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right';

export type TimelineParamValue = string | number | boolean;

export type TimelineCaptionWord = {
  ms: number;
  dur: number;
  text: string;
};

export type TimelineClipPatch = {
  gain?: number;
  fadeInF?: number;
  fadeOutF?: number;
  speed?: number;
  fit?: 'cover' | 'contain';
  muteSource?: boolean;
  name?: string;
  transition?: TimelineTransition | null;
  stillMotion?: TimelineStillMotion;
  params?: Record<string, TimelineParamValue>;
  scene?: SceneEdit;
  style?: 'pop' | 'karaoke' | 'lines' | 'minimal';
  position?: 'top' | 'center' | 'bottom';
  scale?: number;
  colorToken?: string;
  words?: readonly TimelineCaptionWord[];
};

export type TimelineEditOp =
  | { op: 'track_add'; kind: TimelineTrackKind; name?: string; at?: number; id?: string }
  | { op: 'track_set'; id: string; name?: string; muted?: boolean; locked?: boolean; gainDb?: number; duck?: boolean; duckDb?: number }
  | { op: 'track_move'; id: string; to: number }
  | { op: 'track_remove'; id: string }
  | { op: 'settings'; width?: number; height?: number; fps?: TimelineFps; require_empty?: boolean }
  | {
      op: 'place';
      track: string;
      start: number | 'end';
      id?: string;
      clip?: Record<string, unknown>;
      from_nodes?: string[];
      layout?: 'sequence';
      gap?: number;
      transition?: TimelineTransition;
      fit_to_music?: string;
      stillMotion?: TimelineStillMotion;
      dur?: number;
    }
  | { op: 'move'; id: string; start?: number; track?: string }
  | { op: 'trim'; id: string; edge: 'start' | 'end'; to: number }
  | { op: 'split'; id: string; at: number; right_id?: string }
  | { op: 'remove'; id: string; ripple?: boolean }
  | { op: 'duplicate'; id: string; start?: number }
  | { op: 'set'; id: string; patch: TimelineClipPatch }
  | { op: 'replace_source'; id: string; src: TimelineSourceRef | { node: string }; keepTrim?: boolean }
  | { op: 'storyboard'; edit: StoryboardEdit };

export type StudioTimelineEditResult =
  | {
      applied: number;
      created: string[];
      changed: string[];
      durationF: number;
      warnings: string[];
    }
  | {
      error: {
        code: string;
        op_index: number;
        message: string;
      };
    };

/** Applies an atomic batch of 1..64 timeline edits on the Studio host (10 s native deadline). */
export const studioTimelineEdit = (args: {
  project_id: string;
  client_id: string;
  ops: readonly TimelineEditOp[];
}): Promise<StudioTimelineEditResult> => {
  if (isBrowserPreview) {
    return Promise.reject(new Error('Canvases are unavailable in the browser preview.'));
  }
  if (args.ops.length === 0 || args.ops.length > STUDIO_TIMELINE_EDIT_MAX_OPS) {
    return Promise.reject(new Error('Timeline edits require between 1 and 64 ops.'));
  }
  return invokeFinite<StudioTimelineEditResult>('studio_timeline_edit', {
    project_id: args.project_id,
    client_id: args.client_id,
    ops: args.ops,
  });
};
