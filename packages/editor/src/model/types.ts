import type { MotionScene, SceneEdit } from './scene.js';

export type Fps = 24 | 25 | 30 | 60;

export interface TimelineSettings {
  width: number;
  height: number;
  fps: Fps;
  /** Optional CSS color painted behind every clip. Validated by `isCssColor`. */
  background?: string;
}

export type TrackKind =
  | 'video'
  | 'overlay'
  | 'motion'
  | 'music'
  | 'voice'
  | 'sfx'
  | 'caption';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  order: number;
  muted: boolean;
  locked: boolean;
  gainDb: number;
  duck?: boolean;
  duckDb?: number;
}

export interface SourceRef {
  hash: string;
  ext: string;
  bytes?: number;
  durationMs?: number;
  w?: number;
  h?: number;
  fps?: number;
  hasAudio?: boolean;
  node?: string;
}

export interface ClipBase {
  id: string;
  track: string;
  start: number;
  dur: number;
  name?: string;
  pending?: string;
  failed?: boolean;
}

export type StillMotion =
  | 'none'
  | 'zoom-in'
  | 'zoom-out'
  | 'pan-left'
  | 'pan-right';

export type TransitionKind =
  | 'dissolve'
  | 'fade-black'
  | 'wipe-left'
  | 'wipe-right'
  | 'slide-left'
  | 'slide-right';

export interface ClipTransition {
  kind: TransitionKind;
  frames: number;
}

export type ClipMediaKind = 'video' | 'image' | 'audio';

export interface MediaClip extends ClipBase {
  type: 'media';
  mediaKind: ClipMediaKind;
  src: SourceRef | null;
  inMs: number;
  speed: number;
  gain: number;
  fadeInF: number;
  fadeOutF: number;
  fit: 'cover' | 'contain';
  muteSource: boolean;
  stillMotion?: StillMotion;
  transition?: ClipTransition;
}

export type ParamValue = string | number | boolean;

export type ParamType =
  | 'text'
  | 'color'
  | 'number'
  | 'enum'
  | 'image'
  | 'font'
  | 'bool';

export interface ParamDef {
  key: string;
  type: ParamType;
  label: string;
  default: ParamValue;
  min?: number;
  max?: number;
  options?: string[];
}

export interface MotionBeat {
  id: string;
  label: string;
  startMs: number;
  durationMs: number;
}

export interface MotionClip extends ClipBase {
  type: 'motion';
  blockId: string | null;
  source: SourceRef;
  revision: number;
  params: Record<string, ParamValue>;
  paramDefs: ParamDef[];
  assets: Record<string, SourceRef>;
  scope: 'full' | 'overlay';
  scene?: MotionScene;
  inMs?: number;
  sourceDurationMs?: number;
  sourcePath?: string;
  /** Opaque id shared by placements of one imported source file. Independent of HTML content. */
  sourceGroupId?: string;
  beats?: MotionBeat[];
}

export interface CaptionWord {
  ms: number;
  dur: number;
  text: string;
}

export type CaptionStyle = 'pop' | 'karaoke' | 'lines' | 'minimal';
export type CaptionPosition = 'top' | 'center' | 'bottom';

export interface CaptionClip extends ClipBase {
  type: 'caption';
  words: CaptionWord[];
  style: CaptionStyle;
  position: CaptionPosition;
  scale: number;
  colorToken: string;
}

export type Clip = MediaClip | MotionClip | CaptionClip;

export interface Timeline {
  settings: TimelineSettings;
  tracks: Track[];
  clips: Clip[];
  /** The review plan: scenes, feedback and approvals. Optional so existing projects are unchanged. */
  storyboard?: import('./storyboard.js').Storyboard;
}

export type NewMediaClip = Omit<
  MediaClip,
  'id' | 'track' | 'start' | 'inMs' | 'speed' | 'gain' | 'fadeInF' | 'fadeOutF' | 'fit' | 'muteSource' | 'src'
> & {
  id?: string;
  src?: SourceRef | { node: string } | null;
  inMs?: number;
  speed?: number;
  gain?: number;
  fadeInF?: number;
  fadeOutF?: number;
  fit?: 'cover' | 'contain';
  muteSource?: boolean;
};

export type NewMotionClip = Omit<
  MotionClip,
  'id' | 'track' | 'start' | 'revision' | 'params' | 'paramDefs' | 'assets' | 'scope' | 'scene'
> & {
  id?: string;
  revision?: number;
  params?: Record<string, ParamValue>;
  paramDefs?: ParamDef[];
  assets?: Record<string, SourceRef>;
  scope?: 'full' | 'overlay';
};

export type NewCaptionClip = Omit<
  CaptionClip,
  'id' | 'track' | 'start' | 'style' | 'position' | 'scale' | 'colorToken'
> & {
  id?: string;
  style?: CaptionStyle;
  position?: CaptionPosition;
  scale?: number;
  colorToken?: string;
};

export type NewClip = NewMediaClip | NewMotionClip | NewCaptionClip;

export type MediaClipPatch = Partial<
  Pick<
    MediaClip,
    | 'gain'
    | 'fadeInF'
    | 'fadeOutF'
    | 'speed'
    | 'fit'
    | 'muteSource'
    | 'name'
    | 'stillMotion'
  >
> & {
  transition?: ClipTransition | null;
  params?: Record<string, ParamValue>;
  scene?: SceneEdit;
  style?: CaptionStyle;
  position?: CaptionPosition;
  scale?: number;
  colorToken?: string;
  words?: CaptionWord[];
};

export interface SequencePlaceFields {
  from_nodes?: string[];
  layout?: 'sequence';
  gap?: number;
  transition?: ClipTransition;
  fit_to_music?: string;
  stillMotion?: StillMotion;
  dur?: number;
}

export type TimelineOp =
  | { op: 'track_add'; kind: TrackKind; name?: string; at?: number; id?: string }
  | { op: 'track_set'; id: string; name?: string; muted?: boolean; locked?: boolean; gainDb?: number; duck?: boolean; duckDb?: number }
  | { op: 'track_move'; id: string; to: number }
  | { op: 'track_remove'; id: string }
  | { op: 'settings'; width?: number; height?: number; fps?: Fps; background?: string | null; require_empty?: boolean }
  | ({ op: 'place'; track: string; start: number | 'end'; clip?: NewClip } & SequencePlaceFields)
  | { op: 'move'; id: string; start?: number; track?: string }
  | { op: 'trim'; id: string; edge: 'start' | 'end'; to: number }
  | { op: 'split'; id: string; at: number; right_id?: string }
  | { op: 'remove'; id: string; ripple?: boolean }
  | { op: 'duplicate'; id: string; start?: number }
  | { op: 'set'; id: string; patch: MediaClipPatch }
  | { op: 'replace_source'; id: string; src: SourceRef | { node: string }; keepTrim?: boolean }
  | { op: 'storyboard'; edit: import('./storyboard.js').StoryboardEdit };

export type TimelineEditErrorCode =
  | 'invalid_op'
  | 'not_found'
  | 'overlap'
  | 'track_kind'
  | 'locked'
  | 'limit'
  | 'violation';

export interface TimelineEditError {
  code: TimelineEditErrorCode;
  op_index: number;
  message: string;
}

export type TimelineEditOutcome =
  | {
      applied: number;
      created: string[];
      changed: string[];
      durationF: number;
      warnings: string[];
    }
  | { error: TimelineEditError };
