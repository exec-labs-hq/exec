import type { Timeline, TransitionKind } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { findEditableClip } from './ops-helpers.js';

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
