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

function hasConflictingAgentRunLease(
  session: ProjectSession,
  callerActor?: string,
): boolean {
  for (const run of session.runs.values()) {
    if (run.phase === "running" && run.actor !== callerActor) return true;
  }
  for (const lease of session.leases.list()) {
    if (lease.actor.startsWith("agent:") && lease.actor !== callerActor) return true;
  }
  return false;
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

function summarizeClip(session: ProjectSession, clip: Clip): ExportClipSummary {
  const name = clipDisplayName(session, clip);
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

  const basePlan = await planTimelineOp(session);
  const rawTimeline = readTimeline(session.project.doc);
  const working = structuredClone(rawTimeline);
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
      blobBytes: mediaByteSizes(session.project),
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

  const clips = plan.clips.map((clip) => summarizeClip(session, clip));
  const capturePage =
    planned.motionSpans.length > 0
      ? await compileOverlayCaptureSpec(
          session,
          plan,
          planned.spec.settings.width,
          planned.spec.settings.height,
        )
      : undefined;

  const rawTitle = String(session.project.meta.get("title") ?? "").trim();
  return {
    projectTitle: rawTitle || "video",
    spec: planned.spec,
    motionSpans: planned.motionSpans,
    media: planned.media,
    clips,
    planHash: planned.planHash,
    estimate: planned.estimate,
    ...(capturePage ? { capturePage } : {}),
  };
}
