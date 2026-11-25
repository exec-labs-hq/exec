import type { CaptionClip, MediaClip, MotionClip } from '../../src/model/index.js';
import type { PlanExportOptions } from '../../src/export/index.js';

export const HASH_VID_A = '1'.repeat(40);
export const HASH_VID_B = '2'.repeat(40);
export const HASH_IMG_A = '3'.repeat(40);
export const HASH_AUD_A = '4'.repeat(40);
export const HASH_MOT_A = '5'.repeat(40);
export const HASH_VID_C = '7'.repeat(40);

export function createGoldenExportOptions(
  overrides: Partial<PlanExportOptions> = {},
): PlanExportOptions {
  return {
    roots: ['/media'],
    jobDir: '/tmp/job',
    outDir: '/out',
    name: 'export',
    resolvePath: (src) => `/media/${src.hash}.${src.ext}`,
    ...overrides,
  };
}

export function vTrack(id = 'trk_v1', order = 0, kind: 'video' | 'overlay' = 'video') {
  return {
    id,
    kind,
    name: id,
    order,
    muted: false,
    locked: false,
    gainDb: 0,
  };
}

export function makeVid(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'vid_1',
    track: 'trk_v1',
    type: 'media',
    mediaKind: 'video',
    start: 0,
    dur: 90,
    src: { hash: HASH_VID_A, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
    inMs: 500,
    speed: 1,
    gain: 1,
    fadeInF: 0,
    fadeOutF: 0,
    fit: 'cover',
    muteSource: false,
    ...overrides,
  };
}

export function makeImg(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'img_1',
    track: 'trk_v1',
    type: 'media',
    mediaKind: 'image',
    start: 0,
    dur: 150,
    src: { hash: HASH_IMG_A, ext: 'png', w: 1920, h: 1080 },
    inMs: 0,
    speed: 1,
    gain: 1,
    fadeInF: 0,
    fadeOutF: 0,
    fit: 'cover',
    muteSource: true,
    stillMotion: 'zoom-in',
    ...overrides,
  };
}

export function makeAud(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'aud_1',
    track: 'trk_a1',
    type: 'media',
    mediaKind: 'audio',
    start: 0,
    dur: 120,
    src: { hash: HASH_AUD_A, ext: 'mp3', durationMs: 8000, hasAudio: true },
    inMs: 0,
    speed: 1,
    gain: 1,
    fadeInF: 0,
    fadeOutF: 0,
    fit: 'contain',
    muteSource: false,
    ...overrides,
  };
}

export function makeMot(overrides: Partial<MotionClip> = {}): MotionClip {
  return {
    id: 'mot_1',
    track: 'trk_m1',
    type: 'motion',
    start: 45,
    dur: 30,
    blockId: 'title-kinetic',
    source: { hash: HASH_MOT_A, ext: 'html', bytes: 512 },
    revision: 1,
    params: { headline: 'Launch' },
    paramDefs: [{ key: 'headline', type: 'text', label: 'Headline', default: 'Title' }],
    assets: {},
    scope: 'overlay',
    ...overrides,
  };
}

export function makeCap(overrides: Partial<CaptionClip> = {}): CaptionClip {
  return {
    id: 'cap_1',
    track: 'trk_c1',
    type: 'caption',
    start: 0,
    dur: 30,
    words: [{ ms: 0, dur: 400, text: 'Ship' }],
    style: 'pop',
    position: 'bottom',
    scale: 1,
    colorToken: 'primary',
    ...overrides,
  };
}
