import {
  canonicalJson, motionAssetSources,
  type CaptionClip, type Clip, type MediaClip, type MotionBeat, type MotionClip,
  type SourceRef, type Storyboard, type Timeline, type TimelineOp, type Track,
} from 'exec-video/model';
import * as Y from 'yjs';
import { DEFAULT_TIMELINE_SETTINGS, readTimelineSettings, writeTimelineSettings } from './timeline-settings';

export const TIMELINE_ROOT_KEY = 'timeline';
export { DEFAULT_TIMELINE_SETTINGS };

export function hasTimeline(doc: Y.Doc): boolean {
  return doc.share.has(TIMELINE_ROOT_KEY) && doc.getMap(TIMELINE_ROOT_KEY).size > 0;
}

export function ensureTimelineRoot(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(TIMELINE_ROOT_KEY);
}

export function ensureTimeline(doc: Y.Doc): Y.Map<unknown> {
  const root = doc.getMap(TIMELINE_ROOT_KEY);
  if (!(root.get('settings') instanceof Y.Map)) {
    root.set('settings', new Y.Map<unknown>([
      ['width', DEFAULT_TIMELINE_SETTINGS.width],
      ['height', DEFAULT_TIMELINE_SETTINGS.height],
      ['fps', DEFAULT_TIMELINE_SETTINGS.fps],
    ]));
  }
  if (!(root.get('trackOrder') instanceof Y.Array)) root.set('trackOrder', new Y.Array<string>());
  if (!(root.get('tracks') instanceof Y.Map)) root.set('tracks', new Y.Map<Y.Map<unknown>>());
  if (!(root.get('clips') instanceof Y.Map)) root.set('clips', new Y.Map<Y.Map<unknown>>());
  return root;
}

function parseJsonObject<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  const parsed: unknown = JSON.parse(raw);
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as T)
    : fallback;
}

function parseJsonArray<T, F = T[]>(raw: unknown, fallback: F): T[] | F {
  if (typeof raw !== 'string') return fallback;
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? (parsed as T[]) : fallback;
}

function readClipFromMap(id: string, map: Y.Map<unknown>): Clip {
  const type = String(map.get('type'));
  const base = {
    id,
    track: String(map.get('track')),
    start: Number(map.get('start')),
    dur: Number(map.get('dur')),
    ...(typeof map.get('name') === 'string' ? { name: map.get('name') as string } : {}),
    ...(typeof map.get('pending') === 'string' ? { pending: map.get('pending') as string } : {}),
    ...(map.get('failed') === true ? { failed: true } : {}),
  };
  if (type === 'media') {
    const transition = parseJsonObject<MediaClip['transition']>(map.get('transition'), undefined);
    const stillMotion = map.get('stillMotion') as MediaClip['stillMotion'];
    return {
      ...base,
      type: 'media',
      mediaKind: map.get('mediaKind') as MediaClip['mediaKind'],
      src: parseJsonObject<SourceRef | null>(map.get('src'), null),
      inMs: Number(map.get('inMs') ?? 0),
      speed: Number(map.get('speed') ?? 1),
      gain: Number(map.get('gain') ?? 1),
      fadeInF: Number(map.get('fadeInF') ?? 0),
      fadeOutF: Number(map.get('fadeOutF') ?? 0),
      fit: (map.get('fit') as MediaClip['fit']) ?? 'cover',
      muteSource: Boolean(map.get('muteSource')),
      ...(stillMotion !== undefined ? { stillMotion } : {}),
      ...(transition !== undefined ? { transition } : {}),
    };
  }
  if (type === 'motion') {
    const scene = parseJsonObject<MotionClip['scene']>(map.get('scene'), undefined);
    const inMsRaw = map.get('inMs'), durMsRaw = map.get('sourceDurationMs'), srcPath = map.get('sourcePath'), groupId = map.get('sourceGroupId');
    const beats = parseJsonArray<MotionBeat, undefined>(map.get('beats'), undefined);
    return {
      ...base,
      type: 'motion',
      blockId: (map.get('blockId') as string | null) ?? null,
      source: parseJsonObject<SourceRef>(map.get('source'), { hash: '', ext: '' }),
      revision: Number(map.get('revision') ?? 1),
      params: parseJsonObject<MotionClip['params']>(map.get('params'), {}),
      paramDefs: parseJsonArray<MotionClip['paramDefs'][number]>(map.get('paramDefs'), []),
      assets: parseJsonObject<MotionClip['assets']>(map.get('assets'), {}),
      ...(scene !== undefined && { scene }),
      ...(typeof inMsRaw === 'number' && Number.isFinite(inMsRaw) && inMsRaw >= 0 && { inMs: inMsRaw }),
      ...(typeof durMsRaw === 'number' && Number.isFinite(durMsRaw) && durMsRaw > 0 && { sourceDurationMs: durMsRaw }),
      ...(typeof srcPath === 'string' && srcPath.length > 0 && { sourcePath: srcPath }),
      ...(typeof groupId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(groupId) && { sourceGroupId: groupId }),
      ...(beats !== undefined && { beats }),
      scope: (map.get('scope') as MotionClip['scope']) ?? 'overlay',
    };
  }
  return {
    ...base,
    type: 'caption',
    words: parseJsonArray<CaptionClip['words'][number]>(map.get('words'), []),
    style: (map.get('style') as CaptionClip['style']) ?? 'pop',
    position: (map.get('position') as CaptionClip['position']) ?? 'bottom',
    scale: Number(map.get('scale') ?? 1),
    colorToken: String(map.get('colorToken') ?? 'text-primary'),
  };
}

function clipToYEntries(clip: Clip): Record<string, unknown> {
  const out: Record<string, unknown> = { type: clip.type, track: clip.track, start: clip.start, dur: clip.dur };
  if (clip.name !== undefined) out.name = clip.name;
  if (clip.pending !== undefined) out.pending = clip.pending;
  if (clip.failed === true) out.failed = true;
  if (clip.type === 'media') {
    Object.assign(out, {
      mediaKind: clip.mediaKind, src: canonicalJson(clip.src), inMs: clip.inMs, speed: clip.speed,
      gain: clip.gain, fadeInF: clip.fadeInF, fadeOutF: clip.fadeOutF, fit: clip.fit, muteSource: clip.muteSource,
    });
    if (clip.stillMotion !== undefined) out.stillMotion = clip.stillMotion;
    if (clip.transition !== undefined) out.transition = canonicalJson(clip.transition);
  } else if (clip.type === 'motion') {
    Object.assign(out, {
      blockId: clip.blockId, source: canonicalJson(clip.source), revision: clip.revision,
      params: canonicalJson(clip.params), paramDefs: canonicalJson(clip.paramDefs),
      assets: canonicalJson(clip.assets), scope: clip.scope,
      ...(clip.scene !== undefined && { scene: canonicalJson(clip.scene) }),
      ...(clip.inMs !== undefined && { inMs: clip.inMs }),
      ...(clip.sourceDurationMs !== undefined && { sourceDurationMs: clip.sourceDurationMs }),
      ...(clip.sourcePath !== undefined && { sourcePath: clip.sourcePath }),
      ...(clip.sourceGroupId !== undefined && { sourceGroupId: clip.sourceGroupId }),
      ...(clip.beats !== undefined && { beats: canonicalJson(clip.beats) }),
    });
  } else {
    Object.assign(out, {
      words: canonicalJson(clip.words), style: clip.style,
      position: clip.position, scale: clip.scale, colorToken: clip.colorToken,
    });
  }
  return out;
}

export function readTimeline(doc: Y.Doc): Timeline {
  if (!hasTimeline(doc)) return { settings: { ...DEFAULT_TIMELINE_SETTINGS }, tracks: [], clips: [] };
  const root = doc.getMap(TIMELINE_ROOT_KEY);
  const settings = readTimelineSettings(root.get('settings') as Y.Map<unknown> | undefined);
  const orderArr = root.get('trackOrder') as Y.Array<string> | undefined;
  const tracksMap = root.get('tracks') as Y.Map<Y.Map<unknown>> | undefined;
  const seen = new Set<string>();
  const tracks: Track[] = [];
  const pushTrack = (id: string) => {
    if (seen.has(id)) return;
    const tMap = tracksMap?.get(id);
    if (!tMap) return;
    seen.add(id);
    tracks.push({
      id,
      kind: tMap.get('kind') as Track['kind'],
      name: String(tMap.get('name') ?? id),
      order: tracks.length,
      muted: Boolean(tMap.get('muted')),
      locked: Boolean(tMap.get('locked')),
      gainDb: Number(tMap.get('gainDb') ?? 0),
      ...(typeof tMap.get('duck') === 'boolean' ? { duck: tMap.get('duck') as boolean } : {}),
      ...(typeof tMap.get('duckDb') === 'number' ? { duckDb: Number(tMap.get('duckDb')) } : {}),
    });
  };
  for (const id of orderArr ? orderArr.toArray() : []) pushTrack(id);
  if (tracksMap) for (const id of [...tracksMap.keys()].sort()) pushTrack(id);
  const orderIndex = new Map(tracks.map((t) => [t.id, t.order]));
  const clipsMap = root.get('clips') as Y.Map<Y.Map<unknown>> | undefined;
  const clips: Clip[] = [];
  if (clipsMap) for (const [id, cMap] of clipsMap) clips.push(readClipFromMap(id, cMap));
  clips.sort((a, b) => {
    const tDiff = (orderIndex.get(a.track) ?? 0) - (orderIndex.get(b.track) ?? 0);
    return tDiff !== 0 ? tDiff : a.start - b.start || (a.id < b.id ? -1 : 1);
  });
  const storyboard = parseJsonObject<Storyboard | undefined>(root.get('storyboard'), undefined);
  return { settings, tracks, clips, ...(storyboard ? { storyboard } : {}) };
}

function syncTrackOrder(orderArr: Y.Array<string>, next: readonly string[]): void {
  const cur = orderArr.toArray();
  const m = cur.length;
  const n = next.length;
  if (m === n && cur.every((id, idx) => id === next[idx])) return;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = cur[i] === next[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const keepCur = new Uint8Array(m);
  const keepNext = new Uint8Array(n);
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (cur[i] === next[j]) {
      keepCur[i] = 1;
      keepNext[j] = 1;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  for (let idx = m - 1; idx >= 0; idx--) {
    if (!keepCur[idx]) orderArr.delete(idx, 1);
  }
  for (let idx = 0; idx < n; idx++) {
    if (!keepNext[idx]) orderArr.insert(idx, [next[idx]!]);
  }
}

export function applyTimelineState(doc: Y.Doc, next: Timeline): void {
  const root = ensureTimeline(doc);
  writeTimelineSettings(root.get('settings') as Y.Map<unknown>, next.settings);
  const tracksMap = root.get('tracks') as Y.Map<Y.Map<unknown>>;
  const seenTrackIds = new Set<string>();
  const sortedTracks = [...next.tracks]
    .sort((a, b) => a.order - b.order)
    .filter((t) => (seenTrackIds.has(t.id) ? false : (seenTrackIds.add(t.id), true)));
  const wantedTracks = seenTrackIds;
  for (const existingId of [...tracksMap.keys()]) {
    if (!wantedTracks.has(existingId)) tracksMap.delete(existingId);
  }
  for (const track of sortedTracks) {
    const entries: Record<string, unknown> = {
      kind: track.kind,
      name: track.name,
      muted: track.muted,
      locked: track.locked,
      gainDb: track.gainDb,
      ...(track.duck !== undefined ? { duck: track.duck } : {}),
      ...(track.duckDb !== undefined ? { duckDb: track.duckDb } : {}),
    };
    const tMap = tracksMap.get(track.id);
    if (!tMap) tracksMap.set(track.id, new Y.Map<unknown>(Object.entries(entries)));
    else {
      for (const k of [...tMap.keys()]) if (!Object.hasOwn(entries, k)) tMap.delete(k);
      for (const [k, val] of Object.entries(entries)) if (tMap.get(k) !== val) tMap.set(k, val);
    }
  }
  syncTrackOrder(root.get('trackOrder') as Y.Array<string>, sortedTracks.map((t) => t.id));
  // The review plan is one JSON value: every edit goes through the host, so whole-board replacement is safe.
  if (next.storyboard === undefined) {
    if (root.has('storyboard')) root.delete('storyboard');
  } else {
    const encoded = canonicalJson(next.storyboard);
    if (root.get('storyboard') !== encoded) root.set('storyboard', encoded);
  }
  const clipsMap = root.get('clips') as Y.Map<Y.Map<unknown>>;
  const wantedClips = new Set(next.clips.map((c) => c.id));
  for (const existingId of [...clipsMap.keys()]) {
    if (!wantedClips.has(existingId)) clipsMap.delete(existingId);
  }
  for (const clip of next.clips) {
    const entries = clipToYEntries(clip);
    const cMap = clipsMap.get(clip.id);
    if (!cMap) clipsMap.set(clip.id, new Y.Map<unknown>(Object.entries(entries)));
    else {
      for (const k of [...cMap.keys()]) if (!Object.hasOwn(entries, k)) cMap.delete(k);
      for (const [k, val] of Object.entries(entries)) if (cMap.get(k) !== val) cMap.set(k, val);
    }
  }
}

export function writeOps(
  doc: Y.Doc,
  ops: readonly TimelineOp[],
  applyFn: (current: Timeline, batch: readonly TimelineOp[]) => Timeline,
): Timeline {
  const next = applyFn(readTimeline(doc), ops);
  doc.transact(() => applyTimelineState(doc, next));
  return next;
}

export function timelineReferencedSources(timeline: Timeline): SourceRef[] {
  const refs: SourceRef[] = [];
  for (const clip of timeline.clips) {
    if (clip.type === 'media' && clip.src) refs.push(clip.src);
    else if (clip.type === 'motion') {
      refs.push(clip.source);
      for (const asset of motionAssetSources(clip)) refs.push(asset);
    }
  }
  return refs;
}

export function timelineReferencedHashes(timeline: Timeline): Set<string> {
  return new Set(timelineReferencedSources(timeline).map((ref) => ref.hash));
}
