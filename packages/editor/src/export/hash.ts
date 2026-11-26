import type { AudioMixPlan } from '../compile/index.js';
import { canonicalJson, type TimelineBrand, type TimelinePlan } from '../model/plan.js';
import { sha256Hex } from '../model/sha256.js';
import type {
  CaptionClip,
  CaptionPosition,
  CaptionStyle,
  CaptionWord,
  MotionClip,
  ParamDef,
  ParamValue,
} from '../model/types.js';
import type { MotionScene } from '../model/scene.js';
import type { AudioItem } from './audio.js';
import { buildMotionSpans, type MotionSpanJob } from './motion-spans.js';
import type { ExportSettings, ExportSpec } from './plan.js';
import type { VisualItem } from './visual.js';

export interface CanonicalMotionClipHashEntry {
  id: string;
  trackOrder: number;
  start: number;
  dur: number;
  blockId: string | null;
  source: string;
  params: Record<string, ParamValue>;
  paramDefs: ParamDef[];
  assets: Record<string, string>;
  scope: 'full' | 'overlay';
  scene?: Omit<MotionScene, 'revision'>;
  inMs?: number;
  sourceDurationMs?: number;
  revision?: number;
}

export interface CanonicalCaptionClipHashEntry {
  id: string;
  trackOrder: number;
  start: number;
  dur: number;
  words: CaptionWord[];
  style: CaptionStyle;
  position: CaptionPosition;
  scale: number;
  colorToken: string;
}

export interface CanonicalBrandHashEntry {
  colors: Record<string, string>;
  fonts: Array<{ family: string; src: string }>;
}

export interface ExportSpecWithoutPaths {
  v: 1;
  settings: ExportSettings;
  durationF: number;
  visual: Array<Omit<VisualItem, 'path'> & { src?: string }>;
  overlays: Array<{ startF: number; endF: number; opaque?: boolean; zOrder?: number }>;
  audio: Array<Omit<AudioItem, 'path'> & { src?: string }>;
  motionClips?: CanonicalMotionClipHashEntry[];
  captionClips?: CanonicalCaptionClipHashEntry[];
  brand?: CanonicalBrandHashEntry;
  background?: string;
}

export interface ExportHashContext {
  tracks: TimelinePlan['tracks'];
  clips: TimelinePlan['clips'];
  brand: TimelineBrand;
  motionSpans?: readonly MotionSpanJob[];
  background?: string;
  audioMix?: AudioMixPlan;
}

function buildTrackOrderMap(tracks: TimelinePlan['tracks']): Map<string, number> {
  const sorted = [...tracks].sort(
    (a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const map = new Map<string, number>();
  for (let i = 0; i < sorted.length; i++) {
    map.set(sorted[i]!.id, i);
  }
  return map;
}

export function specWithoutPaths(
  spec: ExportSpec,
  context?: ExportHashContext,
): ExportSpecWithoutPaths {
  if (!context) {
    return {
      v: spec.v,
      settings: { ...spec.settings },
      durationF: spec.durationF,
      visual: spec.visual.map(({ path: _path, ...rest }) => rest),
      overlays: spec.overlays.map(({ file: _file, ...rest }) => rest),
      audio: spec.audio.map(({ path: _path, ...rest }) => rest),
    };
  }

  const mediaSrcById = new Map<string, string>();
  for (const clip of context.clips) {
    if (clip.type === 'media' && clip.src !== null) {
      mediaSrcById.set(clip.id, `${clip.src.hash}.${clip.src.ext}`);
    }
  }
  if (context.audioMix) {
    for (const mixClip of context.audioMix.clips) {
      if (!mediaSrcById.has(mixClip.id)) {
        mediaSrcById.set(mixClip.id, `${mixClip.hash}.${mixClip.ext}`);
      }
    }
  }

  const spans = context.motionSpans ?? buildMotionSpans(context.clips, undefined, context.tracks);
  const base: ExportSpecWithoutPaths = {
    v: spec.v,
    settings: { ...spec.settings },
    durationF: spec.durationF,
    visual: spec.visual.map(({ path: _path, ...rest }) => ({
      ...rest,
      ...(mediaSrcById.has(rest.id) ? { src: mediaSrcById.get(rest.id)! } : {}),
    })),
    overlays: spans.map((span) => ({
      startF: span.startF,
      endF: span.endF,
      opaque: span.opaque,
      ...(span.zOrder !== undefined ? { zOrder: span.zOrder } : {}),
    })),
    audio: spec.audio.map(({ path: _path, ...rest }) => ({
      ...rest,
      ...(mediaSrcById.has(rest.id) ? { src: mediaSrcById.get(rest.id)! } : {}),
    })),
  };

  if (spans.length === 0) {
    return base;
  }

  const trackOrder = buildTrackOrderMap(context.tracks);
  const sortByTrackAndStart = <T extends { track: string; start: number; id: string }>(
    a: T,
    b: T,
  ): number => {
    const diff = (trackOrder.get(a.track) ?? 0) - (trackOrder.get(b.track) ?? 0);
    if (diff !== 0) return diff;
    if (a.start !== b.start) return a.start - b.start;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };

  const motionClips = context.clips
    .filter((clip): clip is MotionClip => clip.type === 'motion')
    .sort(sortByTrackAndStart)
    .map((clip): CanonicalMotionClipHashEntry => {
      const assets: Record<string, string> = {};
      for (const key of Object.keys(clip.assets).sort()) {
        const ref = clip.assets[key]!;
        assets[key] = `${ref.hash}.${ref.ext}`;
      }
      return {
        id: clip.id,
        trackOrder: trackOrder.get(clip.track) ?? 0,
        start: clip.start,
        dur: clip.dur,
        blockId: clip.blockId,
        source: `${clip.source.hash}.${clip.source.ext}`,
        params: { ...clip.params },
        paramDefs: clip.paramDefs.map((def) => ({ ...def })),
        assets,
        scope: clip.scope,
        ...(clip.scene && { scene: { width: clip.scene.width, height: clip.scene.height, layers: clip.scene.layers } }),
        ...(clip.inMs !== undefined && clip.inMs > 0 ? { inMs: clip.inMs } : {}),
        ...(clip.sourceDurationMs !== undefined ? { sourceDurationMs: clip.sourceDurationMs } : {}),
        ...(clip.revision > 1 ? { revision: clip.revision } : {}),
      };
    });

  const captionClips = context.clips
    .filter((clip): clip is CaptionClip => clip.type === 'caption')
    .sort(sortByTrackAndStart)
    .map(
      (clip): CanonicalCaptionClipHashEntry => ({
        id: clip.id,
        trackOrder: trackOrder.get(clip.track) ?? 0,
        start: clip.start,
        dur: clip.dur,
        words: clip.words.map((w) => ({ ms: w.ms, dur: w.dur, text: w.text })),
        style: clip.style,
        position: clip.position,
        scale: clip.scale,
        colorToken: clip.colorToken,
      }),
    );

  const brand: CanonicalBrandHashEntry = {
    colors: { ...context.brand.colors },
    fonts: [...context.brand.fonts]
      .sort((a, b) =>
        a.family < b.family ? -1 : a.family > b.family ? 1 : a.hash < b.hash ? -1 : 1,
      )
      .map((f) => ({ family: f.family, src: `${f.hash}.${f.ext}` })),
  };

  return {
    ...base,
    motionClips,
    captionClips,
    brand,
    ...(context.background ? { background: context.background } : {}),
  };
}

export function computeExportPlanHash(spec: ExportSpec, context?: ExportHashContext): string {
  return sha256Hex(canonicalJson(specWithoutPaths(spec, context)));
}
