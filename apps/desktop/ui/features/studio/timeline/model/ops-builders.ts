import type { Timeline, TransitionKind } from 'exec-video/model';
import type { TimelineEditOp, TimelineSourceRef } from '../../../../platform/tauri/studio/timeline.js';
import {
  buildShiftSubsequentOps,
  buildTrimBatch,
  canCutClipAtFrame,
  canDropClipOnTrack,
  computeStartTrimInMs,
  findEditableClip,
} from './ops-helpers.js';
import { buildTransitionBatch } from './transition-batch.js';

export { computeStartTrimInMs };

export function buildMoveOps(args: { readonly timeline: Timeline; readonly clipId: string; readonly targetStart: number; readonly targetTrackId?: string; readonly ripple?: boolean }): TimelineEditOp[] {
  const found = findEditableClip(args.timeline, args.clipId);
  if (!found) return [];
  const nextStart = Math.max(0, Math.round(args.targetStart));
  const dstTrackId = args.targetTrackId ?? found.clip.track;
  if (!canDropClipOnTrack(found.clip, args.timeline.tracks.find((t) => t.id === dstTrackId))) return [];
  if (nextStart === found.clip.start && dstTrackId === found.clip.track) return [];
  const ops: TimelineEditOp[] = [];
  if (args.ripple && dstTrackId === found.clip.track) {
    const delta = nextStart - found.clip.start;
    const shifts = buildShiftSubsequentOps(args.timeline.clips, found.clip.track, found.clip.start + found.clip.dur, delta, found.clip.id);
    if (delta > 0) ops.push(...shifts);
    ops.push({ op: 'move', id: found.clip.id, start: nextStart });
    if (delta < 0) ops.push(...shifts);
  } else {
    ops.push({ op: 'move', id: found.clip.id, start: nextStart, ...(dstTrackId !== found.clip.track ? { track: dstTrackId } : {}) });
  }
  if (found.clip.type === 'media' && found.clip.transition && (dstTrackId !== found.clip.track || nextStart === 0)) {
    ops.push({ op: 'set', id: found.clip.id, patch: { transition: null } });
  }
  return ops;
}

export function buildTrimOps(args: { readonly timeline: Timeline; readonly clipId: string; readonly edge: 'start' | 'end'; readonly targetFrame: number; readonly ripple?: boolean }): TimelineEditOp[] {
  return buildTrimBatch(args.timeline, args.clipId, args.edge, args.targetFrame, args.ripple);
}

export function buildSplitOps(args: { readonly timeline: Timeline; readonly playheadFrame: number; readonly selection: ReadonlySet<string> }): TimelineEditOp[] {
  const at = Math.round(args.playheadFrame);
  const candidates = args.selection.size > 0 ? args.timeline.clips.filter((c) => args.selection.has(c.id)) : args.timeline.clips;
  return candidates.filter((c) => canCutClipAtFrame(c, at) && findEditableClip(args.timeline, c.id) !== null).map((c) => ({ op: 'split', id: c.id, at }));
}

export function buildRemoveOps(args: { readonly timeline: Timeline; readonly clipIds: Iterable<string>; readonly ripple?: boolean }): TimelineEditOp[] {
  const targets = [...new Set(args.clipIds)].map((id) => findEditableClip(args.timeline, id)?.clip).filter((c): c is NonNullable<typeof c> => Boolean(c));
  if (args.ripple) targets.sort((a, b) => b.start - a.start);
  return targets.map((c) => (args.ripple ? { op: 'remove', id: c.id, ripple: true } : { op: 'remove', id: c.id }));
}

export function buildDuplicateOps(args: { readonly timeline: Timeline; readonly clipIds: Iterable<string>; readonly targetStart?: number; readonly ripple?: boolean }): TimelineEditOp[] {
  const ops: TimelineEditOp[] = [];
  for (const id of args.clipIds) {
    const found = findEditableClip(args.timeline, id);
    if (!found) continue;
    const afterEnd = found.clip.start + found.clip.dur;
    if (args.targetStart !== undefined) { ops.push({ op: 'duplicate', id, start: Math.max(0, Math.round(args.targetStart)) }); continue; }
    const trackClips = args.timeline.clips.filter((c) => c.track === found.clip.track);
    const blocked = trackClips.some((c) => c.id !== id && c.start < afterEnd + found.clip.dur && c.start + c.dur > afterEnd);
    if (blocked && args.ripple) {
      ops.push(...buildShiftSubsequentOps(args.timeline.clips, found.clip.track, afterEnd, found.clip.dur, id), { op: 'duplicate', id, start: afterEnd });
    } else if (blocked) ops.push({ op: 'duplicate', id, start: trackClips.reduce((m, c) => Math.max(m, c.start + c.dur), 0) });
    else ops.push({ op: 'duplicate', id, start: afterEnd });
  }
  return ops;
}

export function buildTransitionOps(args: { readonly timeline: Timeline; readonly clipId: string; readonly kind?: TransitionKind; readonly frames?: number; readonly ripple?: boolean }): TimelineEditOp[] {
  return buildTransitionBatch(args.timeline, args.clipId, args.kind, args.frames, args.ripple);
}

export function buildReplaceSourceOps(args: { readonly timeline: Timeline; readonly clipId: string; readonly src: TimelineSourceRef | { node: string }; readonly keepTrim?: boolean }): TimelineEditOp[] {
  const found = findEditableClip(args.timeline, args.clipId);
  if (!found || found.clip.type !== 'media') return [];
  return [{ op: 'replace_source', id: args.clipId, src: args.src, keepTrim: args.keepTrim ?? true }];
}
