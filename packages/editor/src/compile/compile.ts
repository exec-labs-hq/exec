import { validate, type ValidateOptions, type Violation, type ViolationCode } from '../model/invariants.js';
import { motionAssetSources } from '../model/scene.js';
import type { TimelinePlan } from '../model/plan.js';
import { framesToMs, framesToSec, timelineDurationFrames } from '../model/time.js';
import type { Clip, MediaClip, ParamValue, SourceRef, Track } from '../model/types.js';
import type { DuckingOptions, PeaksLookup } from './audio-ducking.js';
import { buildAudioMixPlan, type AudioMixClip, type AudioMixPlan } from './audio-plan.js';
import { buildBrandStyles, round6 } from './brand.js';
import { buildCaptionStylesCss, renderCaptionClip } from './caption.js';
import { assembleCompositionDocument, renderMediaClipElement } from './render-document.js';
import { MOTION3D_EXT } from '../scene3d/types.js';
import { renderMotion3DClip, serializeMotion3DSpec, type CompiledMotion3DClipEntry } from './render-motion3d.js';
import { renderMotionClip } from './scoping.js';
import { buildStillMotionTween, buildTransitionTweens } from './transitions.js';

export type CompileMode = 'preview' | 'export';
export type CompileTarget = 'player' | 'capture';
export type MediaUse = 'media' | 'proxy' | 'poster';
export type VendorAssetName = 'hf-runtime' | 'gsap' | 'kit' | 'motion3d-bridge';

export interface CompileRange {
  startF: number;
  endF: number;
}

export interface CompileOptions {
  mode: CompileMode;
  target?: CompileTarget;
  resolveMedia(source: SourceRef, use: MediaUse): string;
  resolveVendor(name: VendorAssetName): string;
  resolvePeaks?(source: SourceRef): string;
  range?: CompileRange;
  motionFragments?: Readonly<Record<string, string>>;
  blobBytes?: ValidateOptions['blobBytes'];
  ducking?: boolean | DuckingOptions;
  peaksByHash?: PeaksLookup;
}

export interface CompileResult {
  html: string;
  audio: AudioMixPlan;
  durationF: number;
  warnings: string[];
  media: SourceRef[];
  planHash: string;
  /** True when the document carries a 3D scene spec; consumers key CSP and staging on this, never on page text. */
  needsMotion3d: boolean;
}

export class CompileError extends Error {
  readonly code: ViolationCode;
  readonly id?: string;
  readonly violations: readonly Violation[];

  constructor(violations: readonly Violation[]) {
    const first = violations[0];
    super(first ? first.message : 'Timeline plan validation failed.');
    this.name = 'CompileError';
    this.code = first ? first.code : 'range';
    this.id = first?.id;
    this.violations = violations;
  }
}

interface ClipWindow {
  clip: Clip;
  trackIndex: number;
  startF: number;
  durF: number;
  headTrimF: number;
  tailTrimF: number;
}

function normalizePlanOrdering(plan: TimelinePlan): {
  trackOrder: Map<string, number>;
  trackById: Map<string, Track>;
  clips: Clip[];
} {
  const tracks = [...plan.tracks]
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((t, idx) => ({ ...t, order: idx }));
  const trackOrder = new Map<string, number>();
  const trackById = new Map<string, Track>();
  for (const t of tracks) {
    trackOrder.set(t.id, t.order);
    trackById.set(t.id, t);
  }
  const clips = [...plan.clips].sort((a, b) => {
    const diff = (trackOrder.get(a.track) ?? 0) - (trackOrder.get(b.track) ?? 0);
    if (diff !== 0) return diff;
    if (a.start !== b.start) return a.start - b.start;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return { trackOrder, trackById, clips };
}

export function compile(plan: TimelinePlan, options: CompileOptions): CompileResult {
  const violations = validate(
    { settings: plan.settings, tracks: plan.tracks, clips: plan.clips },
    { blobBytes: options.blobBytes },
  );
  if (violations.length > 0) {
    throw new CompileError(violations);
  }
  if (options.range !== undefined) {
    const { startF, endF } = options.range;
    if (!Number.isInteger(startF) || !Number.isInteger(endF) || startF < 0 || endF <= startF) {
      throw new CompileError([{ code: 'range', message: 'Compile range requires integers with 0 <= startF < endF.' }]);
    }
  }

  const target: CompileTarget = options.target ?? 'player';
  const { width, height, fps } = plan.settings;
  const { trackOrder, trackById, clips } = normalizePlanOrdering(plan);
  const durationF = options.range ? options.range.endF - options.range.startF : timelineDurationFrames(clips);
  const durationSec = framesToSec(durationF, fps);

  const warnings: string[] = [];
  const mediaRefs: SourceRef[] = [];
  const seenMediaKeys = new Set<string>();
  const recordMedia = (ref: SourceRef): void => {
    const key = `${ref.hash}.${ref.ext}`;
    if (!seenMediaKeys.has(key)) {
      seenMediaKeys.add(key);
      mediaRefs.push(ref);
    }
  };

  const brandOut = buildBrandStyles(plan.brand, options.resolveMedia);
  for (const fontRef of brandOut.fontRefs) recordMedia(fontRef);
  const sortedBrandFonts = [...plan.brand.fonts].sort((a, b) =>
    a.family < b.family ? -1 : a.family > b.family ? 1 : 0,
  );
  const defaultBrandFontFamily = sortedBrandFonts[0]?.family;
  const fullMix =
    target === 'capture'
      ? undefined
      : buildAudioMixPlan(plan, { ducking: options.ducking, peaksByHash: options.peaksByHash });

  const windows: ClipWindow[] = [];
  for (const clip of clips) {
    if (target === 'capture' && clip.type !== 'motion' && clip.type !== 'caption') continue;
    const trackIndex = trackOrder.get(clip.track) ?? 0;
    if (options.range) {
      const { startF: rStart, endF: rEnd } = options.range;
      if (clip.start >= rEnd || clip.start + clip.dur <= rStart) continue;
      const headTrimF = Math.max(0, rStart - clip.start);
      const tailTrimF = Math.max(0, clip.start + clip.dur - rEnd);
      const startF = Math.max(0, clip.start - rStart);
      const endF = Math.min(rEnd - rStart, clip.start + clip.dur - rStart);
      windows.push({ clip, trackIndex, startF, durF: endF - startF, headTrimF, tailTrimF });
    } else {
      windows.push({ clip, trackIndex, startF: clip.start, durF: clip.dur, headTrimF: 0, tailTrimF: 0 });
    }
  }

  const bodyElements: string[] = [];
  const scopedStyles: string[] = [];
  const motionScripts: string[] = [];
  const mainTweens: string[] = [];
  const audioClips: AudioMixClip[] = [];
  const variablesByComp: Record<string, Record<string, ParamValue>> = {};
  const motion3dClips: CompiledMotion3DClipEntry[] = [];
  const prevVisualOnTrack = new Map<number, MediaClip>();
  let hasCaptionClips = false;

  for (const win of windows) {
    const { clip, trackIndex, startF, durF, headTrimF, tailTrimF } = win;
    const startSec = framesToSec(startF, fps);
    const durSec = framesToSec(durF, fps);

    if (clip.type === 'media') {
      if (clip.src === null) {
        warnings.push(`Clip "${clip.id}" has no resolved media source and was skipped.`);
        continue;
      }
      recordMedia(clip.src);
      const rendered = renderMediaClipElement({
        clip,
        mediaEntry: plan.media[clip.src.hash],
        track: trackById.get(clip.track),
        trackIndex,
        startF,
        durF,
        headTrimF,
        startSec,
        durSec,
        fps,
        mode: options.mode,
        resolveMedia: options.resolveMedia,
        fullEnvelope: fullMix?.envelopeByClipId.get(clip.id),
      });
      bodyElements.push(rendered.html);
      if (rendered.audioClip) audioClips.push(rendered.audioClip);

      if (clip.mediaKind === 'image') {
        const p0 = clip.dur > 0 ? headTrimF / clip.dur : 0;
        const p1 = clip.dur > 0 ? (clip.dur - tailTrimF) / clip.dur : 1;
        const smTween = buildStillMotionTween(clip.id, clip.stillMotion, startSec, durSec, p0, p1);
        if (smTween) mainTweens.push(smTween);
      }
      if (clip.mediaKind === 'video' || clip.mediaKind === 'image') {
        const prev = prevVisualOnTrack.get(trackIndex);
        if (clip.transition && prev && headTrimF < clip.transition.frames) {
          mainTweens.push(
            ...buildTransitionTweens(prev.id, clip.id, clip.transition, startF, fps, headTrimF, durF),
          );
        }
        prevVisualOnTrack.set(trackIndex, clip);
      }
    } else if (clip.type === 'motion') {
      for (const asset of motionAssetSources(clip)) recordMedia(asset);
      const mediaStartSec = round6(((clip.inMs ?? 0) / 1000) + framesToSec(headTrimF, fps));
      if (clip.source.ext === MOTION3D_EXT) {
        const rendered3d = renderMotion3DClip({
          clip, startF, durF, headTrimF, startSec, durSec, mediaStartSec, zIndex: trackIndex,
          width, height, fps, rangeStartF: options.range?.startF ?? 0,
          fragmentJson: options.motionFragments?.[clip.source.hash],
          timelineClips: clips, mediaEntries: plan.media,
          resolveMedia: options.resolveMedia, resolvePeaks: options.resolvePeaks,
        });
        bodyElements.push(rendered3d.html);
        motionScripts.push(rendered3d.script);
        motion3dClips.push(rendered3d.specEntry);
        warnings.push(...rendered3d.warnings);
      } else {
        const sceneDurationSec = clip.sourceDurationMs
          ? round6(clip.sourceDurationMs / 1000)
          : round6((clip.inMs ?? 0) / 1000 + framesToSec(clip.dur, fps));
        const rendered = renderMotionClip({
          clip, startSec, durSec, mediaStartSec, trackIndex, width, height, sceneDurationSec,
          fragmentHtml: options.motionFragments?.[clip.source.hash], resolveMedia: options.resolveMedia,
        });
        bodyElements.push(rendered.html);
        scopedStyles.push(...rendered.scopedCss);
        motionScripts.push(...rendered.scripts);
        if (Object.keys(rendered.variables).length > 0) variablesByComp[rendered.compId] = rendered.variables;
      }
    } else {
      hasCaptionClips = true;
      const renderedCaption = renderCaptionClip({
        clip,
        startSec,
        durSec,
        trackIndex,
        headTrimMs: framesToMs(headTrimF, fps),
        windowDurMs: framesToMs(durF, fps),
        brandFontFamily: defaultBrandFontFamily,
        isVertical: height > width,
      });
      bodyElements.push(renderedCaption.html);
      mainTweens.push(...renderedCaption.tweens);
    }
  }

  const html = assembleCompositionDocument({
    width,
    height,
    durationSec,
    target,
    background: plan.settings.background !== undefined && (target !== 'capture' || !clips.some((c) => c.type === 'media' && c.mediaKind !== 'audio')) ? plan.settings.background : undefined,
    brandCss: brandOut.css,
    captionCss: hasCaptionClips ? buildCaptionStylesCss() : undefined,
    scopedStyles,
    bodyElements,
    variablesByComp,
    motionScripts,
    mainTweens,
    resolveVendor: options.resolveVendor,
    motion3dSpecJson: motion3dClips.length > 0
      ? serializeMotion3DSpec({ mode: options.mode, target, width, height, fps, clips: motion3dClips })
      : undefined,
  });

  return {
    html,
    audio: { clips: audioClips, sampleRate: 48000 },
    durationF,
    warnings,
    media: mediaRefs,
    planHash: plan.planHash,
    needsMotion3d: motion3dClips.length > 0,
  };
}
