import type { Fps, SceneStatus, StoryboardScene } from 'exec-video/model';

export const DEFAULT_SCENE_FRAMES = 90;

function seconds(frames: number, fps: Fps): string {
  return `${(frames / fps).toFixed(1)} s`;
}

/** Actual timing once clips exist, the planned draft length before. */
export function sceneTimingLabel(scene: StoryboardScene, status: SceneStatus, fps: Fps): string {
  return status.actual ? seconds(status.actual.durF, fps) : `Planned ${seconds(scene.plannedDurF, fps)}`;
}

/** A plan approval and a rendered approval read differently, and a rendered one says if no still was seen. */
export function approvalLabel(status: SceneStatus): string {
  if (status.approval === 'stale') return 'Changed since approval';
  if (status.approval === 'none') return 'Not approved';
  if (status.kind === 'plan') return 'Plan approved';
  return status.approvedWithStill ? 'Approved' : 'Approved, no still';
}

/** The frame a reviewer looks at: where a current still was taken, else the middle of the linked clips. Null with no clips. */
export function sceneReviewFrame(status: SceneStatus): number | null {
  if (status.keyframe?.current && status.keyframe.atF !== undefined) return status.keyframe.atF;
  return status.actual ? status.actual.startF + Math.floor(status.actual.durF / 2) : null;
}

/** The review frame, or the playhead for a scene with no clips yet. */
export function sceneFrame(status: SceneStatus, playheadFrame: number): number {
  return sceneReviewFrame(status) ?? playheadFrame;
}
