import type { Fps, StillMotion, Timeline, TransitionKind } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { buildShiftSubsequentOps, findEditableClip } from './ops-helpers.js';

export const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4] as const;

export const STILL_MOTION_OPTIONS: ReadonlyArray<{ readonly value: StillMotion; readonly label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'zoom-in', label: 'Zoom in' },
  { value: 'zoom-out', label: 'Zoom out' },
  { value: 'pan-left', label: 'Pan left' },
  { value: 'pan-right', label: 'Pan right' },
];

export const TRANSITION_OPTIONS: ReadonlyArray<{ readonly value: TransitionKind; readonly label: string }> = [
  { value: 'dissolve', label: 'Dissolve' },
  { value: 'fade-black', label: 'Fade to black' },
  { value: 'wipe-left', label: 'Wipe left' },
  { value: 'wipe-right', label: 'Wipe right' },
  { value: 'slide-left', label: 'Slide left' },
  { value: 'slide-right', label: 'Slide right' },
];

export interface ProjectSizePreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export const PROJECT_SIZE_PRESETS: ReadonlyArray<ProjectSizePreset> = [
  { id: '1920x1080', label: '16:9 (1920 x 1080)', width: 1920, height: 1080 },
  { id: '1080x1920', label: '9:16 (1080 x 1920)', width: 1080, height: 1920 },
  { id: '1080x1080', label: '1:1 (1080 x 1080)', width: 1080, height: 1080 },
  { id: '1080x1350', label: '4:5 (1080 x 1350)', width: 1080, height: 1350 },
  { id: '3840x2160', label: '4K 16:9 (3840 x 2160)', width: 3840, height: 2160 },
];

export const FPS_OPTIONS: ReadonlyArray<Fps> = [24, 25, 30, 60];

export function gainToPercent(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0) return 0;
  return Math.round(Math.min(3.98, gain) * 100);
}

export function percentToGain(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return Math.round(Math.min(398, percent)) / 100;
}

export function buildClearTransitionOps(timeline: Timeline, clipId: string, ripple?: boolean): TimelineEditOp[] {
  const found = findEditableClip(timeline, clipId);
  if (!found || found.clip.type !== 'media' || !found.clip.transition) return [];
  const shift = found.clip.transition.frames;
  const nextStart = found.clip.start + shift;
  const ops: TimelineEditOp[] = [];
  if (ripple && shift > 0) {
    ops.push(...buildShiftSubsequentOps(timeline.clips, found.track.id, found.clip.start + found.clip.dur, shift, found.clip.id));
  }
  ops.push({ op: 'move', id: found.clip.id, start: nextStart });
  ops.push({ op: 'set', id: found.clip.id, patch: { transition: null } });
  return ops;
}
