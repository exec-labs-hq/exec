import { buildTimelinePlan, type Timeline, type TimelinePlan } from '../../src/model/index.js';
import type { PlanExportOptions } from '../../src/export/index.js';
import {
  HASH_VID_A,
  HASH_VID_B,
  HASH_VID_C,
  makeAud,
  makeImg,
  makeMot,
  makeVid,
  vTrack,
} from './fixtures.js';

export interface GoldenExportCase {
  name: string;
  goldenFile: string;
  buildPlan: () => TimelinePlan;
  options?: Partial<PlanExportOptions>;
}

export const GOLDEN_EXPORT_CASES: readonly GoldenExportCase[] = [
  {
    name: '01: one video clip',
    goldenFile: '01-one-clip.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [vTrack()],
        clips: [makeVid()],
      }),
  },
  {
    name: '02: two clips with dissolve transitionIn overlapping predecessor',
    goldenFile: '02-two-clips-dissolve.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [vTrack()],
        clips: [
          makeVid({ id: 'vid_1', start: 0, dur: 60, inMs: 0 }),
          makeVid({
            id: 'vid_2',
            start: 48,
            dur: 60,
            inMs: 1000,
            src: { hash: HASH_VID_B, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
            transition: { kind: 'dissolve', frames: 12 },
          }),
        ],
      }),
  },
  {
    name: '03: image with zoom-in stillMotion and static stillMotion omitted',
    goldenFile: '03-image-zoom-in.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [vTrack()],
        clips: [
          makeImg({ id: 'img_1', start: 0, dur: 150, stillMotion: 'zoom-in' }),
          makeImg({ id: 'img_2', start: 150, dur: 60, fit: 'contain', stillMotion: 'none' }),
        ],
      }),
  },
  {
    name: '04: clip with motion title straddling a cut',
    goldenFile: '04-title-straddling-cut.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [
          vTrack('trk_v1', 0),
          { id: 'trk_m1', kind: 'motion', name: 'Motion', order: 1, muted: false, locked: false, gainDb: 0 },
        ],
        clips: [
          makeVid({ id: 'vid_1', start: 0, dur: 60, inMs: 0 }),
          makeVid({
            id: 'vid_2',
            start: 60,
            dur: 60,
            inMs: 0,
            src: { hash: HASH_VID_B, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
          }),
          makeMot({ id: 'mot_1', start: 45, dur: 30, scope: 'overlay' }),
        ],
      }),
  },
  {
    name: '05: timeline visual gap with continuous audio',
    goldenFile: '05-gap.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [
          vTrack('trk_v1', 0),
          { id: 'trk_a1', kind: 'music', name: 'Music', order: 1, muted: false, locked: false, gainDb: 0 },
        ],
        clips: [
          makeVid({ id: 'vid_1', start: 0, dur: 45, inMs: 0 }),
          makeVid({
            id: 'vid_2',
            start: 75,
            dur: 45,
            inMs: 0,
            src: { hash: HASH_VID_B, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
          }),
          makeAud({ id: 'aud_1', start: 0, dur: 120 }),
        ],
      }),
  },
  {
    name: '06: three visual layers in z-order (bottom first)',
    goldenFile: '06-three-layers-z-order.json',
    buildPlan: () => {
      const timeline: Timeline = {
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [
          vTrack('trk_ov2', 4, 'overlay'),
          vTrack('trk_v1', 0, 'video'),
          { id: 'trk_m1', kind: 'motion', name: 'Motion', order: 1, muted: false, locked: false, gainDb: 0 },
          vTrack('trk_ov1', 2, 'overlay'),
        ],
        clips: [
          makeVid({
            id: 'vid_top',
            track: 'trk_ov2',
            start: 30,
            dur: 30,
            inMs: 0,
            fit: 'contain',
            src: { hash: HASH_VID_C, ext: 'mp4', durationMs: 4000, w: 1920, h: 1080, hasAudio: false },
          }),
          makeVid({ id: 'vid_bottom', track: 'trk_v1', start: 0, dur: 90, inMs: 0, fit: 'cover' }),
          makeImg({ id: 'img_mid', track: 'trk_ov1', start: 15, dur: 60, fit: 'contain', stillMotion: 'pan-right' }),
        ],
      };
      return buildTimelinePlan(timeline);
    },
  },
  {
    name: '07: speed 2x audible video clip with fades',
    goldenFile: '07-speed-2x.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [vTrack()],
        clips: [
          makeVid({
            id: 'vid_fast',
            start: 0,
            dur: 60,
            inMs: 1000,
            speed: 2,
            gain: 0.5,
            fadeInF: 15,
            fadeOutF: 15,
            muteSource: false,
            src: { hash: HASH_VID_A, ext: 'mp4', durationMs: 6000, w: 1920, h: 1080, hasAudio: true },
          }),
        ],
      }),
  },
  {
    name: '08: 9:16 vertical project Standard (1080x1920 @ 8000 kbps)',
    goldenFile: '08-vertical-9x16-standard.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1080, height: 1920, fps: 30 },
        tracks: [vTrack()],
        clips: [makeVid({ id: 'vid_1', start: 0, dur: 60, inMs: 0, fit: 'contain' })],
      }),
    options: { quality: 'standard' },
  },
  {
    name: '09: 9:16 vertical project Draft (720x1280 even dims @ 3000 kbps)',
    goldenFile: '09-vertical-9x16-draft.json',
    buildPlan: () =>
      buildTimelinePlan({
        settings: { width: 1080, height: 1920, fps: 30 },
        tracks: [vTrack()],
        clips: [makeVid({ id: 'vid_1', start: 0, dur: 60, inMs: 0, fit: 'contain' })],
      }),
    options: { quality: 'draft' },
  },
];
