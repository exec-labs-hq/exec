import { framesToMs, isClipKindAllowedOnTrack, type Clip, type Fps, type MediaClip, type Timeline, type Track, type TransitionKind } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';

export function findEditableClip(timeline: Timeline, clipId: string): { clip: Clip; track: Track } | null {
  const clip = timeline.clips.find((c) => c.id === clipId);
  if (!clip) return null;
  const track = timeline.tracks.find((t) => t.id === clip.track);
  if (!track || track.locked) return null;
  return { clip, track };
}

export function canCutClipAtFrame(clip: Clip, frame: number): boolean {
  return !clip.pending && !clip.failed && Number.isInteger(frame) && clip.start < frame && frame < clip.start + clip.dur;
}

export function computeStartTrimInMs(clip: MediaClip, targetStart: number, fps: Fps): number {
  const deltaFrames = Math.round(targetStart) - clip.start;
  return clip.inMs + Math.round(framesToMs(deltaFrames, fps) * clip.speed);
}

export function clampStartTrimFrame(clip: Clip, targetFrame: number, fps: Fps): number {
  const maxStart = clip.start + clip.dur - 1;
  let minStart = 0;
  if (clip.type === 'media') {
    const maxBackFrames = Math.ceil((clip.inMs / clip.speed / 1000) * fps);
    minStart = Math.max(0, clip.start - maxBackFrames);
    while (minStart < maxStart && computeStartTrimInMs(clip, minStart, fps) < 0) minStart += 1;
  }
  return Math.max(minStart, Math.min(maxStart, Math.round(targetFrame)));
}

export function clampEndTrimFrame(clip: Clip, targetFrame: number, fps: Fps): number {
  const minEnd = clip.start + 1;
  let maxEnd = Number.MAX_SAFE_INTEGER;
  if (clip.type === 'media' && clip.mediaKind !== 'image' && clip.src?.durationMs !== undefined) {
    const availFrames = Math.floor(((clip.src.durationMs - clip.inMs) / clip.speed / 1000) * fps);
    if (availFrames >= 1) maxEnd = clip.start + availFrames;
  }
  return Math.max(minEnd, Math.min(maxEnd, Math.round(targetFrame)));
}

export function buildShiftSubsequentOps(clips: readonly Clip[], trackId: string, fromFrame: number, deltaFrames: number, excludeId: string): TimelineEditOp[] {
  if (deltaFrames === 0) return [];
  return clips
    .filter((c) => c.track === trackId && c.id !== excludeId && c.start >= fromFrame)
    .sort((a, b) => (deltaFrames > 0 ? b.start - a.start : a.start - b.start))
    .map((c) => ({ op: 'move', id: c.id, start: Math.max(0, c.start + deltaFrames) }));
}

export function canDropClipOnTrack(clip: Clip, targetTrack: Track | undefined): targetTrack is Track {
  return Boolean(targetTrack && !targetTrack.locked && isClipKindAllowedOnTrack(clip, targetTrack.kind));
}

export function buildTrimBatch(timeline: Timeline, clipId: string, edge: 'start' | 'end', targetFrame: number, ripple?: boolean): TimelineEditOp[] {
  const found = findEditableClip(timeline, clipId);
  if (!found) return [];
  const { fps } = timeline.settings;
  const to = edge === 'start' ? clampStartTrimFrame(found.clip, targetFrame, fps) : clampEndTrimFrame(found.clip, targetFrame, fps);
  const oldStart = found.clip.start;
  const oldEnd = oldStart + found.clip.dur;
  const oldEdge = edge === 'start' ? oldStart : oldEnd;
  if (to === oldEdge) return [];
  const newDur = edge === 'start' ? oldEnd - to : to - oldStart;
  const ops: TimelineEditOp[] = [];
  if (ripple && edge === 'start') {
    const shiftDelta = oldStart - to;
    const shifts = buildShiftSubsequentOps(timeline.clips, found.clip.track, oldEnd, shiftDelta, found.clip.id);
    if (shiftDelta > 0) ops.push(...shifts, { op: 'trim', id: found.clip.id, edge: 'start', to }, { op: 'move', id: found.clip.id, start: oldStart });
    else ops.push({ op: 'trim', id: found.clip.id, edge: 'start', to }, { op: 'move', id: found.clip.id, start: oldStart }, ...shifts);
  } else if (ripple && edge === 'end') {
    const delta = to - oldEnd;
    const shifts = buildShiftSubsequentOps(timeline.clips, found.clip.track, oldEnd, delta, found.clip.id);
    if (delta > 0) ops.push(...shifts, { op: 'trim', id: found.clip.id, edge: 'end', to });
    else ops.push({ op: 'trim', id: found.clip.id, edge: 'end', to }, ...shifts);
  } else ops.push({ op: 'trim', id: found.clip.id, edge, to });
  if (found.clip.type === 'media') {
    const maxFade = Math.floor(newDur / 2);
    if (found.clip.fadeInF > maxFade || found.clip.fadeOutF > maxFade) {
      ops.push({ op: 'set', id: found.clip.id, patch: { fadeInF: Math.min(found.clip.fadeInF, maxFade), fadeOutF: Math.min(found.clip.fadeOutF, maxFade) } });
    }
  }
  return ops;
}

export function buildTransitionBatch(timeline: Timeline, clipId: string, kind?: TransitionKind, reqFrames?: number, ripple?: boolean): TimelineEditOp[] {
  const found = findEditableClip(timeline, clipId);
  if (!found || found.clip.type !== 'media' || (found.track.kind !== 'video' && found.track.kind !== 'overlay')) return [];
  const siblings = timeline.clips.filter((c) => c.track === found.track.id).sort((a, b) => a.start - b.start);
  const idx = siblings.findIndex((c) => c.id === found.clip.id);
  const prev = idx > 0 ? siblings[idx - 1] : undefined;
  if (!prev) return [];
  const maxTr = Math.floor(Math.min(prev.dur, found.clip.dur) / 2);
  if (maxTr < 1) return [];
  const defaultF = Math.max(1, Math.round((12 * timeline.settings.fps) / 30));
  const frames = Math.max(1, Math.min(maxTr, Math.round(reqFrames ?? defaultF)));
  const newStart = prev.start + prev.dur - frames;
  const delta = newStart - found.clip.start;
  const ops: TimelineEditOp[] = [];
  if (delta !== 0) ops.push({ op: 'move', id: found.clip.id, start: newStart });
  if (ripple && delta !== 0) for (const later of siblings.slice(idx + 1)) ops.push({ op: 'move', id: later.id, start: Math.max(0, later.start + delta) });
  ops.push({ op: 'set', id: found.clip.id, patch: { transition: { kind: kind ?? 'dissolve', frames } } });
  return ops;
}
