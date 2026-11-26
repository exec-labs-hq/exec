import type { AudioMixPlan } from '../compile/index.js';
import { validate, type ValidateOptions } from '../model/invariants.js';
import type { TimelinePlan } from '../model/plan.js';
import { motionAssetSources } from '../model/scene.js';
import { timelineDurationFrames } from '../model/time.js';
import type { Fps, SourceRef } from '../model/types.js';
import {
  buildAudioItems,
  countAudibleTimelineClips,
  ExportPlanError,
  MAX_EXPORT_AUDIO_CLIPS,
  type AudioItem,
} from './audio.js';
import {
  computeVideoKbps,
  EXPORT_AUDIO_KBPS,
  EXPORT_KEYFRAME_SEC,
  resolveExportDimensions,
  type ExportQuality,
  type ExportSizeOption,
} from './bitrate.js';
import { estimateExport, type ExportEstimate } from './estimate.js';
import {
  computeExportPlanHash,
  specWithoutPaths,
  type ExportHashContext,
  type ExportSpecWithoutPaths,
} from './hash.js';
import { buildMotionSpans, type MotionSpanJob } from './motion-spans.js';
import {
  buildVisualItems,
  defaultResolveSourcePath,
  type ResolveSourcePath,
  type VisualItem,
} from './visual.js';

export {
  computeExportPlanHash,
  specWithoutPaths,
  type ExportHashContext,
  type ExportSpecWithoutPaths,
};

export interface ExportSettings {
  width: number;
  height: number;
  fps: Fps;
  videoKbps: number;
  audioKbps: 192;
  keyframeSec: 2;
}

export interface OverlayRef {
  file: string;
  startF: number;
  endF: number;
  zOrder?: number;
}

export interface ExportSpec {
  v: 1;
  mode?: 'export';
  roots: string[];
  jobDir: string;
  outDir: string;
  name: string;
  settings: ExportSettings;
  durationF: number;
  visual: VisualItem[];
  overlays: OverlayRef[];
  audio: AudioItem[];
}

export interface PlanExportOptions {
  quality?: ExportQuality;
  size?: ExportSizeOption;
  roots?: readonly string[];
  jobDir?: string;
  outDir?: string;
  name?: string;
  audioMix?: AudioMixPlan;
  resolvePath?: ResolveSourcePath;
  resolveOverlayFile?: (span: MotionSpanJob) => string;
  blobBytes?: ValidateOptions['blobBytes'];
}

export interface ExportPlanResult {
  spec: ExportSpec;
  motionSpans: MotionSpanJob[];
  sources: Record<string, SourceRef>;
  /** External assets required by capture or encoding. Motion source is embedded by the host. */
  media: SourceRef[];
  planHash: string;
  estimate: ExportEstimate;
}

function defaultOverlayFile(jobDir: string, span: MotionSpanJob): string {
  if (!jobDir) return `ov${span.index}.mov`;
  const trimmed = jobDir.replace(/\/+$/u, '');
  return `${trimmed}/ov${span.index}.mov`;
}

export function planExport(
  plan: TimelinePlan,
  options: PlanExportOptions = {},
): ExportPlanResult {
  if (
    countAudibleTimelineClips(plan) > MAX_EXPORT_AUDIO_CLIPS ||
    (options.audioMix && options.audioMix.clips.length > MAX_EXPORT_AUDIO_CLIPS)
  ) {
    throw new ExportPlanError(
      'limit',
      `Export supports at most ${MAX_EXPORT_AUDIO_CLIPS} audio clips.`,
    );
  }

  const violations = validate(
    { settings: plan.settings, tracks: plan.tracks, clips: plan.clips },
    { blobBytes: options.blobBytes },
  );
  if (violations.length > 0) {
    const first = violations[0]!;
    throw new ExportPlanError(first.code, first.message, violations, first.id);
  }

  const quality: ExportQuality = options.quality ?? 'standard';
  const { width, height } = resolveExportDimensions(
    plan.settings.width,
    plan.settings.height,
    options.size ?? 'project',
    quality,
  );
  const fps = plan.settings.fps;
  const videoKbps = computeVideoKbps(width, height, fps, quality);
  const settings: ExportSettings = {
    width,
    height,
    fps,
    videoKbps,
    audioKbps: EXPORT_AUDIO_KBPS,
    keyframeSec: EXPORT_KEYFRAME_SEC,
  };

  const sources: Record<string, SourceRef> = {};
  const media: SourceRef[] = [];
  const seenKeys = new Set<string>();
  const recordSource = (ref: SourceRef): void => {
    sources[ref.hash] = ref;
    const key = `${ref.hash}.${ref.ext}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      media.push(ref);
    }
  };

  for (const font of plan.brand.fonts) {
    recordSource({ hash: font.hash, ext: font.ext });
  }
  for (const clip of plan.clips) {
    if (clip.type === 'motion') {
      sources[clip.source.hash] = clip.source;
      for (const asset of motionAssetSources(clip)) recordSource(asset);
    }
  }

  const resolvePath = options.resolvePath ?? defaultResolveSourcePath;
  const visual = buildVisualItems(plan, resolvePath, recordSource);
  const audio = buildAudioItems(plan, {
    audioMix: options.audioMix,
    resolvePath,
    onSource: recordSource,
  });
  const motionSpans = buildMotionSpans(plan.clips, undefined, plan.tracks);

  const jobDir = options.jobDir ?? '';
  const resolveOverlay =
    options.resolveOverlayFile ?? ((span: MotionSpanJob) => defaultOverlayFile(jobDir, span));
  const overlays: OverlayRef[] = motionSpans.map((span) => ({
    file: resolveOverlay(span),
    startF: span.startF,
    endF: span.endF,
    ...(span.zOrder !== undefined ? { zOrder: span.zOrder } : {}),
  }));

  const durationF = timelineDurationFrames(plan.clips);
  const spec: ExportSpec = {
    v: 1,
    roots: [...(options.roots ?? [])],
    jobDir,
    outDir: options.outDir ?? '',
    name: options.name ?? '',
    settings,
    durationF,
    visual,
    overlays,
    audio,
  };

  const planHash = computeExportPlanHash(spec, {
    tracks: plan.tracks,
    clips: plan.clips,
    brand: plan.brand,
    motionSpans,
    audioMix: options.audioMix,
    ...(plan.settings.background ? { background: plan.settings.background } : {}),
  });
  const estimate = estimateExport({
    durationF,
    fps,
    videoKbps,
    audioKbps: EXPORT_AUDIO_KBPS,
    motionSpans,
  });

  return {
    spec,
    motionSpans,
    sources,
    media,
    planHash,
    estimate,
  };
}
