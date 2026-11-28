import { readTimeline } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { buildAudioMixPlan } from "exec-video/compile";
import {
  buildMotionSpans,
  computeVideoKbps,
  estimateExport,
  EXPORT_AUDIO_KBPS,
  ExportPlanError,
  planExport,
  resolveExportDimensions,
  type ExportEstimate,
  type ExportQuality,
  type ExportSizeOption,
  type ExportSpec,
  type MotionSpanJob,
} from "exec-video/export";
import {
  buildTimelinePlan,
  timelineDurationFrames,
  type Clip,
  type Fps,
  type SourceRef,
} from "exec-video/model";
import { hasConflictingAgentRunLease } from "../admission";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { compileOverlayCaptureSpec, type CompiledOverlayPage } from "./motion-capture";
import { rescaleFps } from "./timeline-ops";
import { planTimelineOp } from "./timeline-plan";
import { mediaByteSizes } from "./timeline-validate";

const MAX_PEAKS_BIN_BYTES = 2 * 1024 * 1024;

export interface ExportClipSummary {
  id: string;
  name: string;
  kind: "video" | "image" | "audio" | "motion" | "caption";
  hash?: string;
  ext?: string;
}

export interface TimelineExportStartPlan {
  projectTitle: string;
  spec: ExportSpec;
  motionSpans: MotionSpanJob[];
  media: SourceRef[];
  clips: ExportClipSummary[];
  planHash: string;
  estimate: ExportEstimate;
  capturePage?: CompiledOverlayPage;
}

export interface PlanTimelineExportArgs {
  mode?: "estimate" | "start";
  callerActor?: string;
  size?: ExportSizeOption;
  fps?: Fps;
  quality?: ExportQuality;
}

function clipDisplayName(session: ProjectSession, clip: Clip): string {
  const explicit = clip.name?.trim();
  if (explicit) return explicit;
  if (clip.type === "media" && clip.src?.node) {
    const nodeName = session.editor.graph.getNode(clip.src.node)?.name?.trim();
    if (nodeName) return nodeName;
  }
  return clip.id;
}

function summarizeClip(clip: Clip, name: string): ExportClipSummary {
  if (clip.type === "media") {
    return {
      id: clip.id,
      name,
      kind: clip.mediaKind,
      ...(clip.src ? { hash: clip.src.hash, ext: clip.src.ext } : {}),
    };
  }
  if (clip.type === "motion") {
    return {
      id: clip.id,
      name,
      kind: "motion",
      hash: clip.source.hash,
      ext: clip.source.ext,
    };
  }
  return { id: clip.id, name, kind: "caption" };
}

async function loadVoicePeaks(
  session: ProjectSession,
  clips: readonly Clip[],
): Promise<Map<string, Uint8Array>> {
  const hashes = new Set<string>();
  for (const clip of clips) {
    if (clip.type === "media" && clip.mediaKind === "audio" && clip.src) {
      hashes.add(clip.src.hash);
    }
  }
  const peaksByHash = new Map<string, Uint8Array>();
  for (const hash of hashes) {
    const bytes =
      (await readBytes(session.dir, `media/derived/${hash}/peaks-v1.bin`, MAX_PEAKS_BIN_BYTES, true).catch(
        () => undefined,
      )) ??
      (await readBytes(session.blobDir, `derived/${hash}/peaks-v1.bin`, MAX_PEAKS_BIN_BYTES, true).catch(
        () => undefined,
      ));
    if (bytes && bytes.length > 0) {
      peaksByHash.set(hash, bytes);
    }
  }
  return peaksByHash;
}

export async function planTimelineExportOp(
  session: ProjectSession,
  args: PlanTimelineExportArgs,
): Promise<ExportEstimate | TimelineExportStartPlan> {
  const mode = args.mode ?? "start";
  const quality: ExportQuality = args.quality ?? "standard";
  const size: ExportSizeOption = args.size ?? "project";

  // Pin the editable cut and its metadata before proxy or waveform reads yield.
  const working = readTimeline(session.project.doc);
  const rawTitle = String(session.project.meta.get("title") ?? "").trim();
  const sizes = mediaByteSizes(session.project);
  const clipNames = new Map(working.clips.map((clip) => [clip.id, clipDisplayName(session, clip)]));
  const basePlan = await planTimelineOp(session, working);
  const targetFps: Fps = args.fps ?? working.settings.fps;
  if (targetFps !== working.settings.fps) {
    rescaleFps(working, working.settings.fps, targetFps);
    working.settings.fps = targetFps;
  }

  const plan = buildTimelinePlan(working, {
    brand: basePlan.brand,
    media: basePlan.media,
  });

  if (mode === "estimate") {
    const { width, height } = resolveExportDimensions(
      plan.settings.width,
      plan.settings.height,
      size,
      quality,
    );
    const videoKbps = computeVideoKbps(width, height, targetFps, quality);
    const motionSpans = buildMotionSpans(plan.clips, undefined, plan.tracks);
    const durationF = timelineDurationFrames(plan.clips);
    return estimateExport({
      durationF,
      fps: targetFps,
      videoKbps,
      audioKbps: EXPORT_AUDIO_KBPS,
      motionSpans,
    });
  }

  if (hasConflictingAgentRunLease(session, args.callerActor)) {
    throw new HostError("agent_busy", "The agent is still editing the timeline.");
  }

  const durationF = timelineDurationFrames(plan.clips);
  if (durationF <= 0) {
    throw new HostError(
      "invalid_arguments",
      "Add at least one clip to the timeline before exporting.",
    );
  }

  const peaksByHash = await loadVoicePeaks(session, plan.clips);
  const mix = buildAudioMixPlan(plan, { peaksByHash });

  let planned;
  try {
    planned = planExport(plan, {
      quality,
      size,
      audioMix: mix.audio,
      blobBytes: sizes,
    });
  } catch (err) {
    if (err instanceof ExportPlanError) {
      throw new HostError(
        err.code === "limit" ? "limit" : "invalid_arguments",
        err.message,
      );
    }
    throw err;
  }

  const clips = plan.clips.map((clip) => summarizeClip(clip, clipNames.get(clip.id) ?? clip.id));
  const capturePage =
    planned.motionSpans.length > 0
      ? await compileOverlayCaptureSpec(
          session,
          plan,
          planned.spec.settings.width,
          planned.spec.settings.height,
        )
      : undefined;

  const media = [...planned.media];
  if (capturePage) {
    const seen = new Set(media.map((m) => `${m.hash}.${m.ext}`));
    for (const asset of capturePage.assets) {
      const key = `${asset.hash}.${asset.ext}`;
      if (!seen.has(key)) {
        seen.add(key);
        media.push(asset);
      }
    }
  }
  return {
    projectTitle: rawTitle || "video",
    spec: planned.spec,
    motionSpans: planned.motionSpans,
    media,
    clips,
    planHash: planned.planHash,
    estimate: planned.estimate,
    ...(capturePage ? { capturePage } : {}),
  };
}
