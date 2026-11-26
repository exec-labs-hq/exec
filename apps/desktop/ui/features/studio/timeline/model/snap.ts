import type { Clip } from 'exec-video/model';
import { SNAP_THRESHOLD_PX } from './layout.js';
import type { VisibleFrameRange } from './visible-range.js';
import { clampZoom } from './zoom.js';

export type SnapCandidateKind = 'origin' | 'playhead' | 'clip-start' | 'clip-end' | 'transition' | 'marker';

export interface SnapGuideLine {
  readonly frame: number;
  readonly kind: SnapCandidateKind;
  readonly clipId?: string;
}

export interface SnapResult {
  readonly frame: number;
  readonly snapped: boolean;
  readonly guide: SnapGuideLine | null;
}

export interface SnapOptions {
  readonly enabled: boolean;
  readonly pxPerFrame: number;
  readonly playheadFrame: number;
  readonly clips: readonly Clip[];
  readonly excludeClipIds?: ReadonlySet<string>;
  readonly markers?: readonly number[];
  readonly visibleRange?: VisibleFrameRange;
  readonly thresholdPx?: number;
}

const PRIORITY: Record<SnapCandidateKind, number> = {
  playhead: 0,
  origin: 1,
  'clip-start': 2,
  'clip-end': 2,
  transition: 3,
  marker: 4,
};

function collectCandidates(options: SnapOptions): SnapGuideLine[] {
  const list: SnapGuideLine[] = [{ frame: 0, kind: 'origin' }];
  if (Number.isFinite(options.playheadFrame) && options.playheadFrame >= 0) {
    list.push({ frame: Math.round(options.playheadFrame), kind: 'playhead' });
  }
  for (const m of options.markers ?? []) {
    if (Number.isFinite(m) && m >= 0) list.push({ frame: Math.round(m), kind: 'marker' });
  }
  const excluded = options.excludeClipIds;
  const vr = options.visibleRange;
  for (const clip of options.clips) {
    if (excluded?.has(clip.id)) continue;
    const end = clip.start + clip.dur;
    if (vr && (end < vr.startFrame || clip.start > vr.endFrame)) continue;
    list.push({ frame: clip.start, kind: 'clip-start', clipId: clip.id });
    list.push({ frame: end, kind: 'clip-end', clipId: clip.id });
    if (clip.type === 'media' && clip.transition && clip.transition.frames > 0) {
      list.push({ frame: clip.start + clip.transition.frames, kind: 'transition', clipId: clip.id });
    }
  }
  return list;
}

export function snapFrame(rawFrame: number, options: SnapOptions): SnapResult {
  const base = Math.max(0, Math.round(Number.isFinite(rawFrame) ? rawFrame : 0));
  if (!options.enabled) return { frame: base, snapped: false, guide: null };
  const zoom = clampZoom(options.pxPerFrame);
  const threshold = options.thresholdPx ?? SNAP_THRESHOLD_PX;
  let best: { distPx: number; candidate: SnapGuideLine } | null = null;
  for (const candidate of collectCandidates(options)) {
    const distPx = Math.abs(rawFrame - candidate.frame) * zoom;
    if (distPx > threshold) continue;
    if (!best || distPx < best.distPx || (distPx === best.distPx && PRIORITY[candidate.kind] < PRIORITY[best.candidate.kind])) {
      best = { distPx, candidate };
    }
  }
  return best ? { frame: best.candidate.frame, snapped: true, guide: best.candidate } : { frame: base, snapped: false, guide: null };
}

export function snapClipMove(rawStartFrame: number, durationFrames: number, options: SnapOptions): SnapResult {
  const safeStart = Math.max(0, Math.round(Number.isFinite(rawStartFrame) ? rawStartFrame : 0));
  if (!options.enabled) return { frame: safeStart, snapped: false, guide: null };
  const startSnap = snapFrame(rawStartFrame, options);
  const endSnap = snapFrame(rawStartFrame + durationFrames, options);
  if (startSnap.snapped && (!endSnap.snapped || Math.abs(rawStartFrame - startSnap.frame) <= Math.abs(rawStartFrame + durationFrames - endSnap.frame))) {
    return startSnap;
  }
  if (endSnap.snapped && endSnap.frame - durationFrames >= 0) {
    return { frame: endSnap.frame - durationFrames, snapped: true, guide: endSnap.guide };
  }
  return startSnap;
}
