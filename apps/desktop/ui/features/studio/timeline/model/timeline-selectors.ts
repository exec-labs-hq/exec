import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, Fps, MediaClip, MotionClip, CaptionClip, SourceRef, Timeline, TimelineSettings, Track } from 'exec-video/model';

const DEFAULT_SETTINGS: TimelineSettings = { width: 1920, height: 1080, fps: 30 };

interface YMapLike {
  readonly size: number;
  get(key: string): unknown;
  keys(): IterableIterator<string>;
  entries(): IterableIterator<[string, unknown]>;
}

export function projectHasTimelineOrMedia(project: ProjectDoc | null): boolean {
  if (!project?.doc?.share) return false;
  if (project.doc.share.has('timeline') && project.doc.getMap('timeline').size > 0) return true;
  if (typeof project.media?.values === 'function') {
    for (const record of project.media.values()) {
      const kind = record?.get?.('kind');
      if (kind === 'video' || kind === 'audio') return true;
    }
  }
  if (typeof project.nodes?.values === 'function') {
    for (const node of project.nodes.values()) {
      if (node?.get?.('media') !== undefined || node?.get?.('motion') !== undefined) return true;
    }
  }
  return false;
}

export function selectMediaUse(
  entry: { readonly w?: number; readonly h?: number; readonly proxyReady?: boolean } | null | undefined,
  mode: 'preview' | 'export',
): 'proxy' | 'media' {
  if (mode !== 'preview' || !entry?.proxyReady) return 'media';
  return Math.max(entry.w ?? 0, entry.h ?? 0) > 1920 || Math.min(entry.w ?? 0, entry.h ?? 0) > 1080 ? 'proxy' : 'media';
}

const parseJson = <T>(raw: unknown, fallback: T): T => (typeof raw === 'string' ? (JSON.parse(raw) as T) : fallback);

function readClip(id: string, map: YMapLike): Clip {
  const type = String(map.get('type'));
  const base = {
    id, track: String(map.get('track')), start: Number(map.get('start')), dur: Number(map.get('dur')),
    ...(typeof map.get('name') === 'string' ? { name: map.get('name') as string } : {}),
    ...(typeof map.get('pending') === 'string' ? { pending: map.get('pending') as string } : {}),
    ...(map.get('failed') === true ? { failed: true } : {}),
  };
  if (type === 'media') {
    const transition = parseJson<MediaClip['transition']>(map.get('transition'), undefined);
    const stillMotion = map.get('stillMotion') as MediaClip['stillMotion'];
    return {
      ...base, type: 'media', mediaKind: map.get('mediaKind') as MediaClip['mediaKind'],
      src: parseJson<SourceRef | null>(map.get('src'), null), inMs: Number(map.get('inMs') ?? 0),
      speed: Number(map.get('speed') ?? 1), gain: Number(map.get('gain') ?? 1),
      fadeInF: Number(map.get('fadeInF') ?? 0), fadeOutF: Number(map.get('fadeOutF') ?? 0),
      fit: (map.get('fit') as MediaClip['fit']) ?? 'cover', muteSource: Boolean(map.get('muteSource')),
      ...(stillMotion !== undefined ? { stillMotion } : {}), ...(transition !== undefined ? { transition } : {}),
    };
  }
  if (type === 'motion') {
    return {
      ...base, type: 'motion', blockId: (map.get('blockId') as string | null) ?? null,
      source: parseJson<SourceRef>(map.get('source'), { hash: '', ext: '' }), revision: Number(map.get('revision') ?? 1),
      params: parseJson<MotionClip['params']>(map.get('params'), {}), paramDefs: parseJson<MotionClip['paramDefs']>(map.get('paramDefs'), []),
      assets: parseJson<MotionClip['assets']>(map.get('assets'), {}), scope: (map.get('scope') as MotionClip['scope']) ?? 'overlay',
    };
  }
  return {
    ...base, type: 'caption', words: parseJson<CaptionClip['words']>(map.get('words'), []),
    style: (map.get('style') as CaptionClip['style']) ?? 'pop', position: (map.get('position') as CaptionClip['position']) ?? 'bottom',
    scale: Number(map.get('scale') ?? 1), colorToken: String(map.get('colorToken') ?? 'text-primary'),
  };
}

export function selectTimelineSnapshot(project: ProjectDoc | null, prev: Timeline | null): Timeline {
  if (!project?.doc?.share?.has('timeline') || project.doc.getMap('timeline').size === 0) {
    return prev && prev.tracks.length === 0 && prev.clips.length === 0 ? prev : { settings: { ...DEFAULT_SETTINGS }, tracks: [], clips: [] };
  }
  const root = project.doc.getMap('timeline');
  const sMap = root.get('settings') as YMapLike | undefined;
  const settings: TimelineSettings = { width: Number(sMap?.get('width') ?? 1920), height: Number(sMap?.get('height') ?? 1080), fps: Number(sMap?.get('fps') ?? 30) as Fps };
  const orderArr = root.get('trackOrder') as { toArray(): string[] } | undefined;
  const tMap = root.get('tracks') as YMapLike | undefined;
  const seen = new Set<string>();
  const tracks: Track[] = [];
  const push = (id: string) => {
    const item = !seen.has(id) ? (tMap?.get(id) as YMapLike | undefined) : undefined;
    if (!item) return;
    seen.add(id);
    tracks.push({ id, kind: item.get('kind') as Track['kind'], name: String(item.get('name') ?? id), order: tracks.length, muted: Boolean(item.get('muted')), locked: Boolean(item.get('locked')), gainDb: Number(item.get('gainDb') ?? 0) });
  };
  for (const id of orderArr ? orderArr.toArray() : []) push(id);
  if (tMap) for (const id of [...tMap.keys()].sort()) push(id);
  const cMap = root.get('clips') as YMapLike | undefined;
  const clips: Clip[] = cMap ? [...cMap.entries()].map(([id, item]) => readClip(id, item as YMapLike)) : [];
  const next: Timeline = { settings, tracks, clips };
  return prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}
