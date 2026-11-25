import type { ParamValue } from '../model/types.js';

export type TemplateTrack = 'backdrop' | 'main' | 'accent';

export interface TemplateScene {
  readonly track: TemplateTrack;
  readonly block: string;
  readonly name?: string;
  readonly atMs: number;
  readonly durMs: number;
  readonly params?: Readonly<Record<string, ParamValue>>;
}

export interface TemplateMusic {
  /** Prompt for `video_generate_audio` or the music composer. */
  readonly prompt: string;
  readonly lengthS: number;
}

export interface TemplateMeta {
  readonly id: string;
  readonly name: string;
  readonly blurb: string;
  readonly aspect: '16:9' | '9:16';
  readonly durationMs: number;
  readonly music?: TemplateMusic;
}

export interface TemplateDefinition extends TemplateMeta {
  readonly scenes: readonly TemplateScene[];
}

/** A plain `timeline_edit` op, valid as-is for `video_timeline_edit` and the editor. */
export type TemplateOp =
  | { op: 'settings'; width: number; height: number; fps: 30; require_empty: true }
  | { op: 'track_add'; id: string; kind: 'motion' | 'music'; name: string }
  | {
      op: 'place';
      track: string;
      start: number;
      clip: {
        type: 'motion';
        blockId: string;
        name: string;
        dur: number;
        params: Readonly<Record<string, ParamValue>>;
      };
    };
