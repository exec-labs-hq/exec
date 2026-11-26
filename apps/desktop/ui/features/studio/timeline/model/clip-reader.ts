import type { CaptionClip, Clip, MediaClip, MotionClip, SourceRef } from 'exec-video/model';

export interface YMapLike {
  readonly size: number;
  get(key: string): unknown;
  keys(): IterableIterator<string>;
  entries(): IterableIterator<[string, unknown]>;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

export function readClipFromYMap(id: string, map: YMapLike): Clip {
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
    const transition = parseJson<MediaClip['transition']>(map.get('transition'), undefined);
    const stillMotion = map.get('stillMotion') as MediaClip['stillMotion'];
    return {
      ...base,
      type: 'media',
      mediaKind: map.get('mediaKind') as MediaClip['mediaKind'],
      src: parseJson<SourceRef | null>(map.get('src'), null),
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
    const scene = parseJson<MotionClip['scene']>(map.get('scene'), undefined);
    const inMs = map.get('inMs');
    const sourceDurationMs = map.get('sourceDurationMs');
    const sourcePath = map.get('sourcePath');
    const sourceGroupId = map.get('sourceGroupId');
    const beats = parseJson<MotionClip['beats']>(map.get('beats'), undefined);
    return {
      ...base,
      type: 'motion',
      blockId: (map.get('blockId') as string | null) ?? null,
      source: parseJson<SourceRef>(map.get('source'), { hash: '', ext: '' }),
      revision: Number(map.get('revision') ?? 1),
      params: parseJson<MotionClip['params']>(map.get('params'), {}),
      paramDefs: parseJson<MotionClip['paramDefs']>(map.get('paramDefs'), []),
      assets: parseJson<MotionClip['assets']>(map.get('assets'), {}),
      ...(scene !== undefined && { scene }),
      ...(typeof inMs === 'number' && Number.isFinite(inMs) && inMs >= 0 && { inMs }),
      ...(typeof sourceDurationMs === 'number' && Number.isFinite(sourceDurationMs) && sourceDurationMs > 0 && { sourceDurationMs }),
      ...(typeof sourcePath === 'string' && sourcePath.length > 0 && { sourcePath }),
      ...(typeof sourceGroupId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(sourceGroupId) && { sourceGroupId }),
      ...(Array.isArray(beats) && { beats }),
      scope: (map.get('scope') as MotionClip['scope']) ?? 'overlay',
    };
  }
  return {
    ...base,
    type: 'caption',
    words: parseJson<CaptionClip['words']>(map.get('words'), []),
    style: (map.get('style') as CaptionClip['style']) ?? 'pop',
    position: (map.get('position') as CaptionClip['position']) ?? 'bottom',
    scale: Number(map.get('scale') ?? 1),
    colorToken: String(map.get('colorToken') ?? 'text-primary'),
  };
}
