import { readTimeline } from "@exec-studio/project";
import { readText } from "@exec-studio/project/files";
import { compile } from "exec-video/compile";
import {
  buildTimelinePlan,
  framesToSec,
  type MotionClip,
  type SourceRef,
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

  const hash = found.source.hash;
  const relPath = `media/${hash.slice(0, 2)}/${hash}.html`;
  const rawHtml = await readText(session.dir, relPath, MAX_MOTION_WIRE_HTML_BYTES, true).catch(
    () => undefined,
  );
  if (rawHtml === undefined) {
    throw new HostError("not_found", `Motion source "${hash}" was not found.`);
  }

  const sanitized = sanitizeMotionHtml(rawHtml);
  const paramCheck = validateMotionParams(found.paramDefs, found.params);
  const lintFindings = sanitized.ok
    ? lintMotionFragment(sanitized.html, {
        paramDefs: found.paramDefs,
        durationSec: framesToSec(found.dur, timeline.settings.fps),
        fps: timeline.settings.fps,
      })
    : [];
  const staticFindings: MotionFinding[] = [
    ...sanitized.findings,
    ...paramCheck.findings,
    ...lintFindings,
  ];

  const fullPlan = await planTimelineOp(session);
  const isolatedClip: MotionClip = {
    ...structuredClone(found),
    track: track.id,
    start: 0,
    params: paramCheck.params,
  };
  const clipPlan = buildTimelinePlan(
    {
      settings: timeline.settings,
      tracks: [{ ...structuredClone(track), order: 0 }],
      clips: [isolatedClip],
    },
    {
      brand: fullPlan.brand,
      media: fullPlan.media,
    },
  );

  const compiled = compile(clipPlan, {
    mode: "export",
    target: "capture",
    resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: (name) =>
      name === "hf-runtime"
        ? "vendor/hf-runtime.iife.js"
        : name === "gsap"
          ? "vendor/gsap.min.js"
          : "vendor/exec-kit.iife.js",
    motionFragments: sanitized.ok ? { [hash]: sanitized.html } : undefined,
  });

  return {
    html: compiled.html,
    width: timeline.settings.width,
    height: timeline.settings.height,
    fps: timeline.settings.fps,
    durationF: found.dur,
    staticFindings,
    assets: compiled.media,
    assetKeys: structuredClone(found.assets),
  };
}
