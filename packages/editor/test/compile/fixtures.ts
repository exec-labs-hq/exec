import {
  buildTimelinePlan, type CaptionClip, type MediaClip, type MotionClip,
  type SourceRef, type Timeline, type TimelinePlan,
} from '../../src/model/index.js';
import type { CompileOptions, MediaUse, VendorAssetName } from '../../src/compile/index.js';

export const HASH_VID_A = '1'.repeat(40);
export const HASH_VID_B = '2'.repeat(40);
export const HASH_IMG_A = '3'.repeat(40);
export const HASH_AUD_A = '4'.repeat(40);
export const HASH_MOT_A = '5'.repeat(40);
export const HASH_FONT_A = '6'.repeat(40);

export function createTestOptions(
  overrides: Partial<CompileOptions> = {},
  calls?: { media: Array<{ hash: string; ext: string; use: MediaUse }>; vendor: VendorAssetName[] },
): CompileOptions {
  return {
    mode: 'preview',
    resolveMedia(source: SourceRef, use: MediaUse): string {
      calls?.media.push({ hash: source.hash, ext: source.ext, use });
      if (use === 'proxy') {
        return `exec-studio://proj_test/derived/${source.hash}/proxy-v1`;
      }
      if (use === 'poster') {
        return `exec-studio://proj_test/derived/${source.hash}/poster-v1`;
      }
      return `exec-studio://proj_test/media/${source.hash}.${source.ext}`;
    },
    resolveVendor(name: VendorAssetName): string {
      calls?.vendor.push(name);
      if (name === 'hf-runtime') return '/studio/video-vendor/hf-runtime.iife.js';
      if (name === 'gsap') return '/studio/video-vendor/gsap.min.js';
      return '';
    },
    ...overrides,
  };
}

export function makeVideoClip(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'vid_1',
    track: 'trk_v1',
    type: 'media',
    mediaKind: 'video',
    start: 0,
    dur: 90,
    src: { hash: HASH_VID_A, ext: 'mp4', durationMs: 5000, w: 3840, h: 2160, hasAudio: false },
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

export function makeImageClip(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'img_1',
    track: 'trk_v1',
    type: 'media',
    mediaKind: 'image',
    start: 90,
    dur: 60,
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

export function makeAudioClip(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'aud_1',
    track: 'trk_a1',
    type: 'media',
    mediaKind: 'audio',
    start: 0,
    dur: 150,
    src: { hash: HASH_AUD_A, ext: 'mp3', durationMs: 8000, hasAudio: true },
    inMs: 0,
    speed: 1,
    gain: 0.8,
    fadeInF: 15,
    fadeOutF: 30,
    fit: 'contain',
    muteSource: false,
    ...overrides,
  };
}

export function makeMotionClip(overrides: Partial<MotionClip> = {}): MotionClip {
  return {
    id: 'mot_1',
    track: 'trk_m1',
    type: 'motion',
    start: 15,
    dur: 60,
    blockId: 'title-kinetic',
    source: { hash: HASH_MOT_A, ext: 'html', bytes: 512 },
    revision: 1,
    params: { headline: 'Ship Fast' },
    paramDefs: [
      { key: 'headline', type: 'text', label: 'Headline', default: 'Default Title' },
      { key: 'subhead', type: 'text', label: 'Subhead', default: 'Exec Video' },
    ],
    assets: {},
    scope: 'overlay',
    ...overrides,
  };
}

export function makeCaptionClip(overrides: Partial<CaptionClip> = {}): CaptionClip {
  return {
    id: 'cap_1',
    track: 'trk_c1',
    type: 'caption',
    start: 30,
    dur: 60,
    words: [
      { ms: 0, dur: 450, text: 'Build' },
      { ms: 500, dur: 600, text: 'once.' },
    ],
    style: 'pop',
    position: 'bottom',
    scale: 1,
    colorToken: 'primary',
    ...overrides,
  };
}

export function buildGoldenOneVideoPlan(): TimelinePlan {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'trk_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [makeVideoClip()],
  };
  return buildTimelinePlan(timeline, {
    media: {
      [HASH_VID_A]: { ext: 'mp4', durationMs: 5000, w: 3840, h: 2160, hasAudio: false, proxyReady: true },
    },
  });
}

export function buildGoldenVideoPlusImagePlan(): TimelinePlan {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'trk_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [makeVideoClip({ inMs: 0 }), makeImageClip()],
  };
  return buildTimelinePlan(timeline, {
    media: {
      [HASH_VID_A]: { ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false, proxyReady: false },
      [HASH_IMG_A]: { ext: 'png', w: 1920, h: 1080, proxyReady: false },
    },
  });
}

export function buildGoldenDissolvePlan(): TimelinePlan {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'trk_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [
      makeVideoClip({ id: 'vid_1', start: 0, dur: 60, inMs: 0 }),
      makeVideoClip({
        id: 'vid_2',
        start: 48,
        dur: 60,
        inMs: 1000,
        src: { hash: HASH_VID_B, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
        transition: { kind: 'dissolve', frames: 12 },
      }),
    ],
  };
  return buildTimelinePlan(timeline, {
    media: {
      [HASH_VID_A]: { ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false, proxyReady: false },
      [HASH_VID_B]: { ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false, proxyReady: false },
    },
  });
}

export function buildGoldenVideoMotionMusicPlan(): TimelinePlan {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_m1', kind: 'motion', name: 'Motion 1', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_a1', kind: 'music', name: 'Music 1', order: 2, muted: false, locked: false, gainDb: -6 },
    ],
    clips: [makeVideoClip({ dur: 150, inMs: 0 }), makeMotionClip(), makeAudioClip()],
  };
  return buildTimelinePlan(timeline, {
    media: {
      [HASH_VID_A]: { ext: 'mp4', durationMs: 6000, w: 1920, h: 1080, hasAudio: false, proxyReady: false },
      [HASH_AUD_A]: { ext: 'mp3', durationMs: 8000, hasAudio: true, proxyReady: false },
    },
  });
}

export function buildGoldenVerticalPlan(): TimelinePlan {
  const timeline: Timeline = {
    settings: { width: 1080, height: 1920, fps: 30 },
    tracks: [{ id: 'trk_v1', kind: 'video', name: 'Vertical', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [makeVideoClip({ dur: 60, inMs: 0, fit: 'contain' })],
  };
  return buildTimelinePlan(timeline, {
    brand: {
      colors: { primary: '#f5f5f7', accent: '#3b82f6' },
      fonts: [{ family: 'BrandSans', hash: HASH_FONT_A, ext: 'ttf' }],
    },
    media: {
      [HASH_VID_A]: { ext: 'mp4', durationMs: 4000, w: 1080, h: 1920, hasAudio: false, proxyReady: false },
    },
  });
}

export function buildGoldenRangeCapturePlan(): TimelinePlan {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_m1', kind: 'motion', name: 'Motion 1', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_c1', kind: 'caption', name: 'Captions', order: 2, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_a1', kind: 'music', name: 'Music 1', order: 3, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeVideoClip({ dur: 120, inMs: 0 }),
      makeMotionClip({ id: 'mot_early', start: 0, dur: 20 }),
      makeMotionClip({ id: 'mot_active', start: 45, dur: 30 }),
      makeCaptionClip({ id: 'cap_1', start: 30, dur: 60 }),
      makeAudioClip({ dur: 120, fadeInF: 0, fadeOutF: 0 }),
    ],
  };
  return buildTimelinePlan(timeline);
}
