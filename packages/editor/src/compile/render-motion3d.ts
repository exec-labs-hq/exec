import { canonicalJson, type PlanMediaEntry } from '../model/plan.js';
import { framesToMs } from '../model/time.js';
import type { Clip, Fps, MediaClip, MotionClip, ParamValue, SourceRef } from '../model/types.js';
import {
  MOTION3D_RENDERER_ABI,
  SCENE3D_SCHEMA_VERSION,
  type CompiledMotion3DSpec,
  type Scene3D,
  type Scene3DAudioBinding,
} from '../scene3d/types.js';
import { validateScene3D } from '../scene3d/validate.js';
import { escapeHtmlAttr, round6 } from './brand.js';
import type { CompileMode, CompileTarget, MediaUse } from './compile.js';
import { jsonScriptLiteral } from './scoping.js';

export type CompiledMotion3DClipEntry = CompiledMotion3DSpec['clips'][number];

export interface RenderMotion3DClipParams {
  clip: MotionClip;
  startF: number;
  durF: number;
  headTrimF: number;
  startSec: number;
  durSec: number;
  mediaStartSec: number;
  zIndex: number;
  width: number;
  height: number;
  fps: Fps;
  rangeStartF?: number;
  fragmentJson?: string;
  timelineClips?: readonly Clip[];
  mediaEntries?: Readonly<Record<string, PlanMediaEntry>>;
  resolveMedia: (source: SourceRef, use: MediaUse) => string;
  resolvePeaks?: (source: SourceRef) => string;
}

export interface RenderedMotion3DClip {
  html: string;
  script: string;
  specEntry: CompiledMotion3DClipEntry;
  warnings: string[];
}

function parseMotion3DScene(
  clipId: string,
  sourceHash: string,
  fragmentJson: string | undefined,
  warnings: string[],
): Scene3D | null {
  if (fragmentJson === undefined || fragmentJson.trim().length === 0) {
    warnings.push(`Motion 3D clip "${clipId}" is missing source "${sourceHash}".`);
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fragmentJson);
  } catch {
    warnings.push(`Motion 3D clip "${clipId}" source "${sourceHash}" is not valid JSON.`);
    return null;
  }
  const validated = validateScene3D(parsed);
  if (!validated.ok) {
    warnings.push(
      `Motion 3D clip "${clipId}" failed Scene3D validation: ${validated.errors[0]?.message ?? 'invalid scene'}.`,
    );
    return null;
  }
  return validated.scene;
}

function resolveMotion3DAudioSpec(params: {
  clipId: string;
  binding: Scene3DAudioBinding | null | undefined;
  timelineClips: readonly Clip[];
  mediaEntries: Readonly<Record<string, PlanMediaEntry>>;
  rangeStartF: number;
  resolvePeaks?: (source: SourceRef) => string;
  warnings: string[];
}): CompiledMotion3DClipEntry['audio'] {
  const { clipId, binding, timelineClips, mediaEntries, rangeStartF, resolvePeaks, warnings } = params;
  if (!binding) return null;
  const linked = timelineClips.find((c): c is MediaClip => c.id === binding.clipId && c.type === 'media');
  const hasAudio =
    linked !== undefined &&
    linked.src !== null &&
    (linked.mediaKind === 'audio' ||
      (linked.mediaKind === 'video' &&
        !linked.muteSource &&
        (linked.src.hasAudio === true || mediaEntries[linked.src.hash]?.hasAudio === true)));
  if (!linked || !linked.src || !hasAudio) {
    warnings.push(`Motion 3D clip "${clipId}" references missing or silent audio clip "${binding.clipId}".`);
    return {
      clipId: binding.clipId,
      peaksUrl: '',
      audioStartF: 0,
      audioDurF: 0,
      audioInMs: 0,
      audioSpeed: 1,
      missing: true,
      required: binding.required,
    };
  }
  return {
    clipId: linked.id,
    peaksUrl: resolvePeaks ? resolvePeaks(linked.src) : '',
    audioStartF: linked.start - rangeStartF,
    audioDurF: linked.dur,
    audioInMs: linked.inMs,
    audioSpeed: linked.speed,
    missing: false,
    required: binding.required,
  };
}

export function renderMotion3DClip(params: RenderMotion3DClipParams): RenderedMotion3DClip {
  const {
    clip, startF, durF, headTrimF, startSec, durSec, mediaStartSec, zIndex, width, height, fps,
    rangeStartF = 0, fragmentJson, timelineClips = [], mediaEntries = {}, resolveMedia, resolvePeaks,
  } = params;
  const warnings: string[] = [];
  const compId = `m_${clip.id}`;
  const escapedCompId = escapeHtmlAttr(compId);
  const scene = parseMotion3DScene(clip.id, clip.source.hash, fragmentJson, warnings);
  const inMs = clip.inMs ?? 0;
  const sourceDurationMs = clip.sourceDurationMs ?? scene?.durationMs ?? (inMs + framesToMs(clip.dur, fps));
  const sceneDurationSec = round6(sourceDurationMs / 1000);

  const mergedParams: Record<string, ParamValue> = {};
  for (const def of clip.paramDefs) mergedParams[def.key] = def.default;
  for (const key of Object.keys(clip.params)) mergedParams[key] = clip.params[key]!;
  const sortedParams: Record<string, ParamValue> = {};
  for (const key of Object.keys(mergedParams).sort()) sortedParams[key] = mergedParams[key]!;

  const assetUrls: Record<string, string> = {};
  for (const key of Object.keys(clip.assets).sort()) {
    const assetRef = clip.assets[key]!;
    if (!assetRef.hash) continue;
    const url = resolveMedia(assetRef, 'media');
    if (url) assetUrls[key] = url;
  }

  const audio = resolveMotion3DAudioSpec({
    clipId: clip.id,
    binding: scene?.audioBinding,
    timelineClips,
    mediaEntries,
    rangeStartF,
    resolvePeaks,
    warnings,
  });

  const html = `    <div id="${escapedCompId}" class="clip motion-clip motion3d-clip" data-composition-id="${escapedCompId}" data-start="${startSec}" data-duration="${durSec}" data-media-start="${mediaStartSec}" data-width="${width}" data-height="${height}" style="z-index: ${zIndex};"><canvas id="${escapedCompId}--canvas" class="motion3d-canvas" data-motion3d-slot="${escapedCompId}" width="${width}" height="${height}" style="width:100%;height:100%;display:block;"></canvas></div>`;
  const script = `(function() {\n      var tl = gsap.timeline({ paused: true });\n      tl.to({}, { duration: ${sceneDurationSec} }, 0);\n      window.__timelines[${jsonScriptLiteral(compId)}] = tl;\n    })();`;

  return {
    html,
    script,
    specEntry: {
      clipId: clip.id,
      compId,
      revision: clip.revision,
      sourceHash: clip.source.hash,
      startF,
      durF,
      headTrimF,
      inMs,
      sourceDurationMs,
      scope: clip.scope,
      params: sortedParams,
      assetUrls,
      audio,
      scene,
    },
    warnings,
  };
}

export function escapeJsonScriptContent(json: string): string {
  return json.replace(/<\//g, '<\\/').replace(/<!--/g, '\\u003c!--');
}

export function serializeMotion3DSpec(params: {
  mode: CompileMode;
  target: CompileTarget;
  width: number;
  height: number;
  fps: Fps;
  realmUrl?: string;
  clips: readonly CompiledMotion3DClipEntry[];
}): string {
  const spec: CompiledMotion3DSpec = {
    version: SCENE3D_SCHEMA_VERSION,
    abi: MOTION3D_RENDERER_ABI,
    mode: params.mode,
    target: params.target,
    width: params.width,
    height: params.height,
    fps: params.fps,
    realmUrl: params.realmUrl ?? '',
    clips: [...params.clips],
  };
  return escapeJsonScriptContent(canonicalJson(spec));
}
