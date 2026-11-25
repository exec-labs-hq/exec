export const MAX_SCENES = 64;
export const MAX_SCENE_FEEDBACK = 50;
export const MAX_SCENE_CLIPS = 32;
export const MAX_BEAT_CHARS = 280;
export const MAX_COPY_CHARS = 600;
export const MAX_FEEDBACK_CHARS = 2000;
/** The stored board is one JSON string; the host refuses a document above this length, so edits are refused first. */
export const MAX_STORYBOARD_CHARS = 256 * 1024;

export interface StoryboardKeyframe {
  /** A rendered still registered in the project's media library. */
  hash: string;
  ext: string;
  /** The timeline frame the still was captured at, when it came from the cut. */
  atF?: number;
  /** The scene revision the still shows. The still is out of date once the scene moves past it. */
  revision: string;
}

export interface StoryboardFeedback {
  id: string;
  by: 'person' | 'agent';
  text: string;
  /** The scene revision the author was looking at. */
  revision: string;
  resolved?: boolean;
}

export interface StoryboardScene {
  id: string;
  beat: string;
  copy: string;
  /** Draft length before clips exist. Once clips are linked, the timeline is the truth. */
  plannedDurF: number;
  clipIds: string[];
  keyframe?: StoryboardKeyframe;
  feedback: StoryboardFeedback[];
  /**
   * Approval is bound to the revision the person reviewed. `seen` says whether a current rendered still
   * existed when they approved a rendered scene.
   */
  approval?: { revision: string; seen?: boolean };
}

export interface Storyboard {
  scenes: StoryboardScene[];
}

export type StoryboardPatch = Partial<Pick<StoryboardScene, 'beat' | 'copy' | 'plannedDurF' | 'clipIds'>> & {
  keyframe?: StoryboardKeyframe | null;
};

export type StoryboardEdit =
  | { kind: 'add'; id?: string; beat: string; copy?: string; plannedDurF: number; clipIds?: string[]; at?: number }
  | { kind: 'update'; id: string; patch: StoryboardPatch }
  | { kind: 'remove'; id: string }
  | { kind: 'reorder'; ids: string[] }
  /** `by` is set by the host from the caller's identity; a value sent by the caller is ignored. */
  | { kind: 'comment'; id: string; feedbackId?: string; text: string; by?: 'person' | 'agent'; reviewed: string }
  | { kind: 'resolve'; id: string; feedbackId: string; resolved?: boolean }
  | { kind: 'approve'; id: string; reviewed: string }
  | { kind: 'unapprove'; id: string };

export type ApprovalState = 'none' | 'approved' | 'stale';

export type RevisionKind = 'plan' | 'visual';

export interface SceneStatus {
  revision: string;
  /** `plan`: a scene with no clips on the timeline yet. `visual`: a rendered scene. */
  kind: RevisionKind;
  approval: ApprovalState;
  /** Whether the approval was given on a rendered still of that version. Meaningful for visual approvals. */
  approvedWithStill?: boolean;
  /** Span of the linked clips on the timeline; undefined until at least one exists. */
  actual?: { startF: number; durF: number };
  missingClipIds: string[];
  /** The rendered still, with whether it shows the scene as it is now. */
  keyframe?: StoryboardKeyframe & { current: boolean };
  /** Feedback written against an earlier revision of this scene. */
  feedback: Array<StoryboardFeedback & { outdated: boolean }>;
}

export class StoryboardError extends Error {
  constructor(readonly code: 'invalid' | 'not_found' | 'stale', message: string) {
    super(message);
  }
}
