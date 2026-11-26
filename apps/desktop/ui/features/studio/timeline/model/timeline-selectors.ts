import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, Fps, Timeline, TimelineSettings, Track } from 'exec-video/model';
import { readClipFromYMap, type YMapLike } from './clip-reader.js';

const DEFAULT_SETTINGS: TimelineSettings = { width: 1920, height: 1080, fps: 30 };

export function selectMediaUse(
  entry: { readonly w?: number; readonly h?: number; readonly proxyReady?: boolean } | null | undefined,
  mode: 'preview' | 'export',
): 'proxy' | 'media' {
  if (mode !== 'preview' || !entry?.proxyReady) return 'media';
  return Math.max(entry.w ?? 0, entry.h ?? 0) > 1920 || Math.min(entry.w ?? 0, entry.h ?? 0) > 1080 ? 'proxy' : 'media';
}

function parseStoryboard(raw: string): Timeline['storyboard'] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && Array.isArray((parsed as { scenes?: unknown }).scenes) ? (parsed as Timeline['storyboard']) : undefined;
  } catch { return undefined; }
}

export function selectTimelineSnapshot(project: ProjectDoc | null, prev: Timeline | null): Timeline {
  if (!project?.doc?.share?.has('timeline') || project.doc.getMap('timeline').size === 0) {
    return prev && prev.tracks.length === 0 && prev.clips.length === 0 ? prev : { settings: { ...DEFAULT_SETTINGS }, tracks: [], clips: [] };
  }
  const root = project.doc.getMap('timeline');
  const sMap = root.get('settings') as YMapLike | undefined;
  const background = sMap?.get('background');
  const rawSettings: TimelineSettings = {
    width: Number(sMap?.get('width') ?? 1920), height: Number(sMap?.get('height') ?? 1080), fps: Number(sMap?.get('fps') ?? 30) as Fps,
    ...(typeof background === 'string' && background.length > 0 && { background }),
  };
  const prior = prev?.settings;
  const settings = prior && prior.width === rawSettings.width && prior.height === rawSettings.height && prior.fps === rawSettings.fps
    && prior.background === rawSettings.background ? prior : rawSettings;
  const prevTracks = new Map((prev?.tracks ?? []).map((t) => [t.id, t]));
  const prevClips = new Map((prev?.clips ?? []).map((c) => [c.id, c]));
  const orderArr = root.get('trackOrder') as { toArray(): string[] } | undefined;
  const tMap = root.get('tracks') as YMapLike | undefined;
  const seen = new Set<string>();
  const rawTracks: Track[] = [];
  const push = (id: string) => {
    const item = !seen.has(id) ? (tMap?.get(id) as YMapLike | undefined) : undefined;
    if (!item) return;
    seen.add(id);
    const duck = typeof item.get('duck') === 'boolean' ? (item.get('duck') as boolean) : undefined;
    const duckDb = typeof item.get('duckDb') === 'number' ? Number(item.get('duckDb')) : undefined;
    const nextT: Track = {
      id, kind: item.get('kind') as Track['kind'], name: String(item.get('name') ?? id),
      order: rawTracks.length, muted: Boolean(item.get('muted')), locked: Boolean(item.get('locked')),
      gainDb: Number(item.get('gainDb') ?? 0), ...(duck !== undefined ? { duck } : {}), ...(duckDb !== undefined ? { duckDb } : {}),
    };
    const oldT = prevTracks.get(id);
    rawTracks.push(
      oldT && oldT.kind === nextT.kind && oldT.name === nextT.name && oldT.order === nextT.order &&
      oldT.muted === nextT.muted && oldT.locked === nextT.locked && oldT.gainDb === nextT.gainDb &&
      oldT.duck === nextT.duck && oldT.duckDb === nextT.duckDb ? oldT : nextT,
    );
  };
  for (const id of orderArr ? orderArr.toArray() : []) push(id);
  if (tMap) for (const id of [...tMap.keys()].sort()) push(id);
  const tracks = prev && prev.tracks.length === rawTracks.length && rawTracks.every((t, i) => t === prev.tracks[i]) ? prev.tracks : rawTracks;
  const cMap = root.get('clips') as YMapLike | undefined;
  const rawClips: Clip[] = cMap ? [...cMap.entries()].map(([id, item]) => { const nextC = readClipFromYMap(id, item as YMapLike); const oldC = prevClips.get(id); return oldC && JSON.stringify(oldC) === JSON.stringify(nextC) ? oldC : nextC; }) : [];
  const clips = prev && prev.clips.length === rawClips.length && rawClips.every((c, i) => c === prev.clips[i]) ? prev.clips : rawClips;
  const rawBoard = root.get('storyboard');
  let storyboard: Timeline['storyboard'];
  if (typeof rawBoard === 'string') {
    storyboard = prev?.storyboard && JSON.stringify(prev.storyboard) === rawBoard ? prev.storyboard : parseStoryboard(rawBoard);
  }
  return prev && settings === prev.settings && tracks === prev.tracks && clips === prev.clips && storyboard === prev.storyboard
    ? prev : { settings, tracks, clips, ...(storyboard ? { storyboard } : {}) };
}

export function selectClipsByTrack(clips: readonly Clip[], prev: ReadonlyMap<string, readonly Clip[]> | null): ReadonlyMap<string, readonly Clip[]> {
  const buckets = new Map<string, Clip[]>();
  for (const clip of clips) {
    const list = buckets.get(clip.track);
    if (list) list.push(clip); else buckets.set(clip.track, [clip]);
  }
  const out = new Map<string, readonly Clip[]>();
  for (const [trackId, list] of buckets) {
    list.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
    const old = prev?.get(trackId);
    out.set(trackId, old && old.length === list.length && list.every((c, i) => c === old[i]) ? old : list);
  }
  return out;
}
