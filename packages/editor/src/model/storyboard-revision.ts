import { canonicalJson } from './plan.js';
import { sha256Hex } from './sha256.js';
import type { SceneStatus, StoryboardScene } from './storyboard-types.js';
import type { Clip, Timeline } from './types.js';

export type Reviewed = Pick<Timeline, 'clips' | 'tracks' | 'settings'>;

function span(scene: StoryboardScene, timeline: Reviewed): { start: number; end: number } | undefined {
  const byId = new Map(timeline.clips.map((c) => [c.id, c] as const));
  const found = scene.clipIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  if (found.length === 0) return undefined;
  return { start: Math.min(...found.map((c) => c.start)), end: Math.max(...found.map((c) => c.start + c.dur)) };
}

/**
 * What a reviewer approves. A scene with no clips is a plan: its beat, copy and draft length. A scene with clips is
 * a rendered scene: its beat and copy, the output size, and every clip that overlaps its range on any track (linked
 * or not) with its track's kind, mute, gain and ducking and the relative stacking order of those tracks.
 * Edits elsewhere, track names, locks, and refreshing the still do not change it.
 */
export function sceneRevision(scene: StoryboardScene, timeline: Reviewed): string {
  const range = span(scene, timeline);
  if (!range) {
    return `pr1:${sha256Hex(canonicalJson({ beat: scene.beat, copy: scene.copy, plannedDurF: scene.plannedDurF })).slice(0, 16)}`;
  }
  const tracks = new Map(timeline.tracks.map((t, index) => [t.id, { t, index }] as const));
  const overlapping = timeline.clips.filter((c) => c.start < range.end && c.start + c.dur > range.start && tracks.has(c.track));
  const rank = new Map([...new Set(overlapping.map((c) => c.track))]
    .sort((a, b) => tracks.get(a)!.index - tracks.get(b)!.index).map((id, i) => [id, i] as const));
  const contributors = overlapping
    .map((clip) => {
      const t = tracks.get(clip.track)!.t;
      return { stack: rank.get(clip.track)!, clip, track: { kind: t.kind, muted: t.muted, gainDb: t.gainDb, duck: t.duck ?? null, duckDb: t.duckDb ?? null } };
    })
    .sort((a, b) => a.stack - b.stack || (a.clip.id < b.clip.id ? -1 : 1));
  const { width, height, fps } = timeline.settings;
  const state = canonicalJson({ beat: scene.beat, copy: scene.copy, output: { width, height, fps }, range, contributors });
  return `sr2:${sha256Hex(state).slice(0, 16)}`;
}

export function sceneStatus(scene: StoryboardScene, timeline: Reviewed): SceneStatus {
  const revision = sceneRevision(scene, timeline);
  const byId = new Map<string, Clip>(timeline.clips.map((c) => [c.id, c] as const));
  const range = span(scene, timeline);
  return {
    revision,
    kind: revision.startsWith('sr2:') ? 'visual' : 'plan',
    approval: scene.approval === undefined ? 'none' : scene.approval.revision === revision ? 'approved' : 'stale',
    ...(scene.approval?.revision === revision && revision.startsWith('sr2:') ? { approvedWithStill: scene.approval.seen === true } : {}),
    ...(range ? { actual: { startF: range.start, durF: range.end - range.start } } : {}),
    missingClipIds: scene.clipIds.filter((id) => !byId.has(id)),
    ...(scene.keyframe ? { keyframe: { ...scene.keyframe, current: scene.keyframe.revision === revision } } : {}),
    feedback: scene.feedback.map((f) => ({ ...f, outdated: f.revision !== revision })),
  };
}
