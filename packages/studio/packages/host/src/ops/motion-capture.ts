import { readTimeline } from "@exec-studio/project";
import { readText } from "@exec-studio/project/files";
import { compile } from "exec-video/compile";
import {
  buildTimelinePlan,
  framesToSec,
  type Fps,
  type MotionClip,
  type SourceRef,
  type TimelinePlan,
} from "exec-video/model";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import {
  lintMotionFragment,
  MAX_MOTION_WIRE_HTML_BYTES,
  sanitizeMotionHtml,
  validateMotionParams,
  type MotionFinding,
} from "./motion-contract";
import { planTimelineOp } from "./timeline-plan";

export interface CompiledMotionCapture {
  html: string;
  width: number;
  height: number;
  fps: number;
  durationF: number;
  staticFindings: MotionFinding[];
  assets: SourceRef[];
  assetKeys: Record<string, SourceRef>;
}

export interface CompiledOverlayPage {
  html: string;
  width: number;
  height: number;
  fps: Fps;
  assets: SourceRef[];
  assetKeys: Record<string, SourceRef>;
}

function resolveCaptureVendor(name: "hf-runtime" | "gsap" | "kit"): string {
  if (name === "hf-runtime") return "vendor/hf-runtime.iife.js";
  if (name === "gsap") return "vendor/gsap.min.js";
  return "vendor/exec-kit.iife.js";
}

type CachedFragment = { rawHtml: string; sanitized: { ok: boolean; html: string; findings: MotionFinding[] } };

export async function loadMotionSourceFragment(
  session: ProjectSession,
  clip: MotionClip,
  fps: Fps,
  failCode: "not_found" | "corrupt_media",
  sourceCache?: Map<string, CachedFragment>,
): Promise<{
  sanitizedHtml: string | undefined;
  params: MotionClip["params"];
  staticFindings: MotionFinding[];
}> {
  const hash = clip.source.hash;
  let cached = sourceCache?.get(hash);
  if (!cached) {
    const relPath = `media/${hash.slice(0, 2)}/${hash}.html`;
    const rawHtml = await readText(session.dir, relPath, MAX_MOTION_WIRE_HTML_BYTES, true).catch(() => undefined);
    if (rawHtml === undefined) {
      if (failCode === "corrupt_media") {
        const label = clip.name?.trim() || clip.id;
        throw new HostError("corrupt_media", `A clip could not be read: ${label}. Replace it and try again.`);
      }
      throw new HostError("not_found", `Motion source "${hash}" was not found.`);
    }
    cached = { rawHtml, sanitized: sanitizeMotionHtml(rawHtml) };
    sourceCache?.set(hash, cached);
  }

  const { sanitized } = cached;
  const paramCheck = validateMotionParams(clip.paramDefs, clip.params);
  const lintFindings = sanitized.ok
    ? lintMotionFragment(sanitized.html, {
        paramDefs: clip.paramDefs,
        durationSec: framesToSec(clip.dur, fps),
        fps,
      })
    : [];
  return {
    sanitizedHtml: sanitized.ok ? sanitized.html : undefined,
    params: paramCheck.params,
    staticFindings: [...sanitized.findings, ...paramCheck.findings, ...lintFindings],
  };
}

export async function compileMotionCaptureOp(
  session: ProjectSession,
  args: { clipId: string },
): Promise<CompiledMotionCapture> {
  const timeline = readTimeline(session.project.doc);
  const found = timeline.clips.find((c) => c.id === args.clipId);
  if (!found) {
    throw new HostError("not_found", `Clip "${args.clipId}" was not found.`);
  }
  if (found.type !== "motion") {
    throw new HostError("invalid_arguments", `Clip "${args.clipId}" is not a motion clip.`);
  }
  const track = timeline.tracks.find((t) => t.id === found.track);
  if (!track) {
    throw new HostError("not_found", `Track "${found.track}" was not found.`);
  }

  const loaded = await loadMotionSourceFragment(
    session,
    found,
    timeline.settings.fps,
    "not_found",
  );
  const fullPlan = await planTimelineOp(session);
  const isolatedClip: MotionClip = {
    ...structuredClone(found),
    track: track.id,
    start: 0,
    params: loaded.params,
  };
  const clipPlan = buildTimelinePlan(
    {
      settings: timeline.settings,
      tracks: [{ ...structuredClone(track), order: 0 }],
      clips: [isolatedClip],
    },
    { brand: fullPlan.brand, media: fullPlan.media },
  );

  const compiled = compile(clipPlan, {
    mode: "export",
    target: "capture",
    resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: resolveCaptureVendor,
    motionFragments: loaded.sanitizedHtml
      ? { [found.source.hash]: loaded.sanitizedHtml }
      : undefined,
  });

  return {
    html: compiled.html,
    width: timeline.settings.width,
    height: timeline.settings.height,
    fps: timeline.settings.fps,
    durationF: found.dur,
    staticFindings: loaded.staticFindings,
    assets: compiled.media,
    assetKeys: structuredClone(found.assets),
  };
}

export interface CompiledTimelineLook {
  html: string;
  width: number;
  height: number;
  fps: Fps;
  durationF: number;
  assets: SourceRef[];
  assetKeys: Record<string, SourceRef>;
}

export async function compileTimelineLookOp(
  session: ProjectSession,
): Promise<CompiledTimelineLook> {
  const plan = await planTimelineOp(session);
  const motionFragments: Record<string, string> = {};
  const assetKeys: Record<string, SourceRef> = {};
  const sourceCache = new Map<string, CachedFragment>();
  const updatedClips = [];

  for (const clip of plan.clips) {
    if (clip.type !== "motion") {
      updatedClips.push(clip);
      continue;
    }
    const loaded = await loadMotionSourceFragment(session, clip, plan.settings.fps, "not_found", sourceCache);
    if (loaded.sanitizedHtml) motionFragments[clip.source.hash] = loaded.sanitizedHtml;
    for (const [k, src] of Object.entries(clip.assets)) assetKeys[k] = structuredClone(src);
    updatedClips.push({ ...clip, params: loaded.params });
  }

  const normalizedPlan: TimelinePlan = { ...plan, clips: updatedClips };
  const compiled = compile(normalizedPlan, {
    mode: "export",
    target: "player",
    resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: resolveCaptureVendor,
    motionFragments,
  });
  if (compiled.durationF <= 0) {
    throw new HostError(
      "invalid_arguments",
      "Add at least one clip to the timeline before inspecting frames.",
    );
  }

  return {
    html: compiled.html,
    width: plan.settings.width,
    height: plan.settings.height,
    fps: plan.settings.fps,
    durationF: compiled.durationF,
    assets: compiled.media,
    assetKeys,
  };
}

export async function compileOverlayCaptureSpec(
  session: ProjectSession,
  plan: TimelinePlan,
  targetWidth: number,
  targetHeight: number,
): Promise<CompiledOverlayPage> {
  const motionFragments: Record<string, string> = {};
  const assetKeys: Record<string, SourceRef> = {};
  const sourceCache = new Map<string, CachedFragment>();
  const updatedClips = [];

  for (const clip of plan.clips) {
    if (clip.type !== "motion") {
      updatedClips.push(clip);
      continue;
    }
    const loaded = await loadMotionSourceFragment(session, clip, plan.settings.fps, "corrupt_media", sourceCache);
    if (!loaded.sanitizedHtml) {
      const label = clip.name?.trim() || clip.id;
      throw new HostError("corrupt_media", `A clip could not be read: ${label}. Replace it and try again.`);
    }
    motionFragments[clip.source.hash] = loaded.sanitizedHtml;
    for (const [k, src] of Object.entries(clip.assets)) assetKeys[k] = structuredClone(src);
    updatedClips.push({ ...clip, params: loaded.params });
  }

  const normalizedPlan: TimelinePlan = { ...plan, clips: updatedClips };
  const compiled = compile(normalizedPlan, {
    mode: "export",
    target: "capture",
    resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: resolveCaptureVendor,
    motionFragments,
  });

  let html = compiled.html;
  if (targetWidth !== plan.settings.width || targetHeight !== plan.settings.height) {
    const sx = Number((targetWidth / Math.max(1, plan.settings.width)).toFixed(6));
    const sy = Number((targetHeight / Math.max(1, plan.settings.height)).toFixed(6));
    const scaleTag = `  <style id="exec-capture-scale">#root { transform: scale(${sx}, ${sy}); transform-origin: 0 0; }</style>\n</head>`;
    html = html.replace("</head>", scaleTag);
  }

  return {
    html,
    width: targetWidth,
    height: targetHeight,
    fps: plan.settings.fps,
    assets: compiled.media,
    assetKeys,
  };
}
