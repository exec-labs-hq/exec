import { readTimeline } from "@exec-studio/project";
import { readText, statFile } from "@exec-studio/project/files";
import { compile, type VendorAssetName } from "exec-video/compile";
import {
  buildTimelinePlan, canonicalJson, framesToSec,
  type Clip, type Fps, type MediaClip, type MotionClip, type PlanMediaEntry, type SourceRef, type TimelinePlan,
} from "exec-video/model";
import { canonicalizeScene3D, MAX_SCENE3D_WIRE_BYTES, MOTION3D_EXT, validateScene3D, type Scene3D } from "exec-video/scene3d";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { lintMotionFragment, MAX_MOTION_WIRE_HTML_BYTES, sanitizeMotionHtml, validateMotionParams, type MotionFinding } from "./motion-contract";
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
  needsMotion3d: boolean;
}

export interface CompiledOverlayPage {
  html: string;
  width: number;
  height: number;
  fps: Fps;
  assets: SourceRef[];
  assetKeys: Record<string, SourceRef>;
  needsMotion3d: boolean;
}

function resolveCaptureVendor(name: VendorAssetName): string {
  if (name === "hf-runtime") return "vendor/hf-runtime.iife.js";
  if (name === "gsap") return "vendor/gsap.min.js";
  if (name === "motion3d-bridge") return "vendor/motion3d-host-bridge.js";
  return "vendor/exec-kit.iife.js";
}

type CachedFragment =
  | { kind: "html"; sanitized: { ok: boolean; html: string; findings: MotionFinding[] } }
  | { kind: "motion3d"; canonical?: string; scene3d?: Scene3D; findings: MotionFinding[] };

function throwMissingMotionSource(clip: MotionClip, hash: string, failCode: "not_found" | "corrupt_media"): never {
  if (failCode === "corrupt_media") {
    const label = clip.name?.trim() || clip.id;
    throw new HostError("corrupt_media", `A clip could not be read: ${label}. Replace it and try again.`);
  }
  throw new HostError("not_found", `Motion source "${hash}" was not found.`);
}

export async function loadMotionSourceFragment(
  session: ProjectSession, clip: MotionClip, fps: Fps, failCode: "not_found" | "corrupt_media", sourceCache?: Map<string, CachedFragment>,
): Promise<{ sanitizedHtml: string | undefined; scene3d?: Scene3D; params: MotionClip["params"]; staticFindings: MotionFinding[] }> {
  const hash = clip.source.hash;
  if (clip.source.ext === MOTION3D_EXT) {
    const cacheKey = `${hash}.motion3d`;
    let cached = sourceCache?.get(cacheKey);
    if (!cached || cached.kind !== "motion3d") {
      const raw = await readText(session.dir, `media/${hash.slice(0, 2)}/${hash}.motion3d`, MAX_SCENE3D_WIRE_BYTES, true).catch(() => undefined);
      if (raw === undefined) throwMissingMotionSource(clip, hash, failCode);
      let parsed: unknown;
      let jsonErr = false;
      try { parsed = JSON.parse(raw); } catch { jsonErr = true; }
      if (jsonErr) {
        cached = { kind: "motion3d", findings: [{ level: "error", code: "scene3d_json", message: "3D scene source is not valid JSON." }] };
      } else {
        const res = validateScene3D(parsed);
        cached = res.ok
          ? { kind: "motion3d", canonical: canonicalizeScene3D(res.scene), scene3d: res.scene, findings: [] }
          : { kind: "motion3d", findings: res.errors.map((e) => ({ level: "error", code: e.code, message: `${e.path}: ${e.message}` })) };
      }
      sourceCache?.set(cacheKey, cached);
    }
    const paramCheck = validateMotionParams(clip.paramDefs, clip.params);
    return { sanitizedHtml: cached.canonical, ...(cached.scene3d ? { scene3d: cached.scene3d } : {}), params: paramCheck.params, staticFindings: [...cached.findings, ...paramCheck.findings] };
  }

  const cacheKey = `${hash}.html`;
  let cached = sourceCache?.get(cacheKey);
  if (!cached || cached.kind !== "html") {
    const rawHtml = await readText(session.dir, `media/${hash.slice(0, 2)}/${hash}.html`, MAX_MOTION_WIRE_HTML_BYTES, true).catch(() => undefined);
    if (rawHtml === undefined) throwMissingMotionSource(clip, hash, failCode);
    cached = { kind: "html", sanitized: sanitizeMotionHtml(rawHtml) };
    sourceCache?.set(cacheKey, cached);
  }
  const { sanitized } = cached;
  const paramCheck = validateMotionParams(clip.paramDefs, clip.params);
  const lintFindings = sanitized.ok ? lintMotionFragment(sanitized.html, { paramDefs: clip.paramDefs, durationSec: framesToSec(clip.dur, fps), fps }) : [];
  return {
    sanitizedHtml: sanitized.ok ? sanitized.html : undefined,
    params: paramCheck.params,
    staticFindings: [...sanitized.findings, ...paramCheck.findings, ...lintFindings],
  };
}

async function hasPeaksBin(session: ProjectSession, hash: string): Promise<boolean> {
  const inDir = await statFile(session.dir, `media/derived/${hash}/peaks-v1.bin`, true).catch(() => undefined);
  if (inDir && inDir.size > 0) return true;
  const inBlob =
    (await statFile(session.blobDir, `derived/${hash}/peaks-v1.bin`, true).catch(() => undefined)) ??
    (await statFile(session.blobDir, `media/derived/${hash}/peaks-v1.bin`, true).catch(() => undefined));
  return Boolean(inBlob && inBlob.size > 0);
}

async function collectMotion3DPeaks(
  session: ProjectSession, scenes: readonly Scene3D[], timelineClips: readonly Clip[],
  mediaEntries: Readonly<Record<string, PlanMediaEntry>>, strictRequired: boolean,
): Promise<Set<string>> {
  const peaksHashes = new Set<string>();
  for (const scene of scenes) {
    const binding = scene.audioBinding;
    if (!binding) continue;
    const linked = timelineClips.find((c): c is MediaClip => c.id === binding.clipId && c.type === "media");
    const hasAudio = linked !== undefined && linked.src !== null && (
      linked.mediaKind === "audio" ||
      (linked.mediaKind === "video" && !linked.muteSource && (linked.src.hasAudio === true || mediaEntries[linked.src.hash]?.hasAudio === true))
    );
    if (!linked || !linked.src || !hasAudio) {
      if (strictRequired && binding.required === true) {
        throw new HostError("invalid_arguments", "Relink or remove the missing soundtrack on the 3D scene before exporting.");
      }
      continue;
    }
    if (await hasPeaksBin(session, linked.src.hash)) peaksHashes.add(linked.src.hash);
  }
  return peaksHashes;
}

function attachPeaksAssets(media: SourceRef[], assetKeys: Record<string, SourceRef>, peaksHashes: ReadonlySet<string>): SourceRef[] {
  const out = [...media];
  for (const hash of peaksHashes) {
    const ref: SourceRef = { hash, ext: "peaks-v1.bin" };
    if (!out.some((m) => m.hash === hash && m.ext === ref.ext)) out.push(ref);
    assetKeys[`peaks_${hash.slice(0, 12)}`] = { ...ref };
  }
  return out;
}

export async function compileMotionCaptureOp(
  session: ProjectSession,
  args: { clipId: string },
): Promise<CompiledMotionCapture> {
  const timeline = readTimeline(session.project.doc);
  const found = timeline.clips.find((c) => c.id === args.clipId);
  if (!found) throw new HostError("not_found", `Clip "${args.clipId}" was not found.`);
  if (found.type !== "motion") throw new HostError("invalid_arguments", `Clip "${args.clipId}" is not a motion clip.`);
  const track = timeline.tracks.find((t) => t.id === found.track);
  if (!track) throw new HostError("not_found", `Track "${found.track}" was not found.`);

  const loaded = await loadMotionSourceFragment(session, found, timeline.settings.fps, "not_found");
  const fullPlan = await planTimelineOp(session);
  const isolatedClip: MotionClip = { ...structuredClone(found), track: track.id, start: 0, params: loaded.params };
  const isolatedTracks = [{ ...structuredClone(track), order: 0 }];
  const isolatedClips: Clip[] = [isolatedClip];
  if (loaded.scene3d?.audioBinding) {
    const linked = fullPlan.clips.find((c): c is MediaClip => c.id === loaded.scene3d!.audioBinding!.clipId && c.type === "media");
    const linkedTrack = linked ? timeline.tracks.find((t) => t.id === linked.track) : undefined;
    if (linked && linkedTrack && linked.start < found.start + found.dur && linked.start + linked.dur > found.start) {
      const trimF = Math.max(0, found.start - linked.start);
      const shiftedStart = Math.max(0, linked.start - found.start);
      const maxDur = found.dur - shiftedStart;
      if (maxDur > 0) {
        const shifted: MediaClip = {
          ...structuredClone(linked), start: shiftedStart, dur: Math.max(1, Math.min(maxDur, linked.dur - trimF)),
          inMs: linked.inMs + Math.round(((trimF * 1000) / timeline.settings.fps) * linked.speed), fadeInF: 0, fadeOutF: 0,
        };
        delete shifted.transition;
        if (linkedTrack.id !== track.id) isolatedTracks.push({ ...structuredClone(linkedTrack), order: 1 });
        isolatedClips.push(shifted);
      }
    }
  }
  const peaksHashes = await collectMotion3DPeaks(session, loaded.scene3d ? [loaded.scene3d] : [], fullPlan.clips, fullPlan.media, false);
  const clipPlan = buildTimelinePlan({ settings: timeline.settings, tracks: isolatedTracks, clips: isolatedClips }, { brand: fullPlan.brand, media: fullPlan.media });
  const compiled = compile(clipPlan, {
    mode: "export", target: "capture", resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: resolveCaptureVendor, resolvePeaks: (src) => (peaksHashes.has(src.hash) ? `assets/${src.hash}.peaks-v1.bin` : ""),
    motionFragments: loaded.sanitizedHtml ? { [found.source.hash]: loaded.sanitizedHtml } : undefined,
  });
  const assetKeys = structuredClone(found.assets);
  return {
    html: compiled.html, width: timeline.settings.width, height: timeline.settings.height,
    fps: timeline.settings.fps, durationF: found.dur, staticFindings: loaded.staticFindings,
    assets: attachPeaksAssets(compiled.media, assetKeys, peaksHashes), assetKeys, needsMotion3d: compiled.needsMotion3d,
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
  needsMotion3d: boolean;
}

export async function compileTimelineLookOp(
  session: ProjectSession,
): Promise<CompiledTimelineLook> {
  const plan = await planTimelineOp(session);
  const motionFragments: Record<string, string> = {};
  const assetKeys: Record<string, SourceRef> = {};
  const sourceCache = new Map<string, CachedFragment>();
  const updatedClips: Clip[] = [];
  const scenes3d: Scene3D[] = [];
  for (const clip of plan.clips) {
    if (clip.type !== "motion") { updatedClips.push(clip); continue; }
    const loaded = await loadMotionSourceFragment(session, clip, plan.settings.fps, "not_found", sourceCache);
    if (loaded.sanitizedHtml) motionFragments[clip.source.hash] = loaded.sanitizedHtml;
    if (loaded.scene3d) scenes3d.push(loaded.scene3d);
    for (const [k, src] of Object.entries(clip.assets)) assetKeys[k] = structuredClone(src);
    updatedClips.push({ ...clip, params: loaded.params });
  }
  const peaksHashes = await collectMotion3DPeaks(session, scenes3d, plan.clips, plan.media, false);
  const normalizedPlan: TimelinePlan = { ...plan, clips: updatedClips };
  const compiled = compile(normalizedPlan, {
    mode: "export", target: "player", resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: resolveCaptureVendor, resolvePeaks: (src) => (peaksHashes.has(src.hash) ? `assets/${src.hash}.peaks-v1.bin` : ""),
    motionFragments,
  });
  if (compiled.durationF <= 0) throw new HostError("invalid_arguments", "Add at least one clip to the timeline before inspecting frames.");
  return {
    html: compiled.html, width: plan.settings.width, height: plan.settings.height,
    fps: plan.settings.fps, durationF: compiled.durationF,
    assets: attachPeaksAssets(compiled.media, assetKeys, peaksHashes), assetKeys, needsMotion3d: compiled.needsMotion3d,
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
  const updatedClips: Clip[] = [];
  const scenes3d: Scene3D[] = [];
  for (const clip of plan.clips) {
    if (clip.type !== "motion") { updatedClips.push(clip); continue; }
    const loaded = await loadMotionSourceFragment(session, clip, plan.settings.fps, "corrupt_media", sourceCache);
    if (!loaded.sanitizedHtml) throwMissingMotionSource(clip, clip.source.hash, "corrupt_media");
    motionFragments[clip.source.hash] = loaded.sanitizedHtml;
    if (loaded.scene3d) scenes3d.push(loaded.scene3d);
    for (const [k, src] of Object.entries(clip.assets)) assetKeys[k] = structuredClone(src);
    updatedClips.push({ ...clip, params: loaded.params });
  }
  const peaksHashes = await collectMotion3DPeaks(session, scenes3d, plan.clips, plan.media, true);
  const normalizedPlan: TimelinePlan = { ...plan, clips: updatedClips };
  const compiled = compile(normalizedPlan, {
    mode: "export", target: "capture", resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: resolveCaptureVendor, resolvePeaks: (src) => (peaksHashes.has(src.hash) ? `assets/${src.hash}.peaks-v1.bin` : ""),
    motionFragments,
  });

  let html = compiled.html;
  if (targetWidth !== plan.settings.width || targetHeight !== plan.settings.height) {
    const sx = Number((targetWidth / Math.max(1, plan.settings.width)).toFixed(6));
    const sy = Number((targetHeight / Math.max(1, plan.settings.height)).toFixed(6));
    if (compiled.needsMotion3d) {
      const [pw, ph] = [plan.settings.width, plan.settings.height];
      html = html.replace(/<canvas\b([^>]*\bdata-motion3d-slot="[^"]*"[^>]*)>/g, (_m, attrs: string) =>
        `<canvas${attrs.replace(/\bwidth="\d+"/, `width="${targetWidth}"`).replace(/\bheight="\d+"/, `height="${targetHeight}"`).replace(/\bstyle="[^"]*"/, `style="width:${pw}px;height:${ph}px;display:block;"`)}>`);
      html = html.replace(/<script type="application\/json" id="exec-motion3d-spec">([\s\S]*?)<\/script>/, (_m, rawSpec: string) => {
        const spec = JSON.parse(rawSpec) as Record<string, unknown>;
        spec.width = targetWidth;
        spec.height = targetHeight;
        return `<script type="application/json" id="exec-motion3d-spec">${canonicalJson(spec).replace(/<\//g, "<\\/").replace(/<!--/g, "\\u003c!--")}</script>`;
      });
      html = html.replace("</head>", `  <style id="exec-capture-scale">#root { transform: scale(${sx}, ${sy}); transform-origin: 0 0; } canvas[data-motion3d-slot] { width: ${pw}px !important; height: ${ph}px !important; }</style>\n</head>`);
    } else {
      html = html.replace("</head>", `  <style id="exec-capture-scale">#root { transform: scale(${sx}, ${sy}); transform-origin: 0 0; }</style>\n</head>`);
    }
  }
  return {
    html, width: targetWidth, height: targetHeight, fps: plan.settings.fps,
    assets: attachPeaksAssets(compiled.media, assetKeys, peaksHashes), assetKeys, needsMotion3d: compiled.needsMotion3d,
  };
}
