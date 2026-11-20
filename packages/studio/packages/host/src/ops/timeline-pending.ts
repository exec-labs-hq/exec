import { randomBytes } from "node:crypto";
import { computeImageHash } from "@exec-studio/scene-graph";
import {
  applyTimelineState,
  ensureTimelineRoot,
  hasTimeline,
  readTimeline,
  timelineReferencedSources,
} from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { createOrigin, transact, type ProjectDoc } from "@exec-studio/sync";
import {
  formatTimelineId,
  isValidTimelineId,
  msToFrames,
  timelineDurationFrames,
  validate,
  type MediaClip,
  type Track,
  type TrackKind,
} from "exec-video/model";
import type { DuplicateStage } from "../duplicate-stage";
import { HostError } from "../errors";
import { MAX_MEDIA_FILE_BYTES } from "../media-limits";
import type { GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { mediaByteSizes } from "./timeline-validate";

export function allocTimelineId(used: Set<string>, requested?: string): string {
  if (requested && isValidTimelineId(requested) && !used.has(requested)) {
    used.add(requested);
    return requested;
  }
  for (let i = 0; i < 16; i++) {
    const candidate = formatTimelineId(randomBytes(12), 12);
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  throw new HostError("invalid_arguments", "Could not allocate timeline id.");
}

export function placePendingAudioTimelineClip(
  session: ProjectSession,
  generationId: string,
  request: GenerationRequest,
): string | undefined {
  if (!request.place) return undefined;
  const kind = request.kind;
  if (kind !== "music" && kind !== "voice" && kind !== "sfx") return undefined;

  ensureTimelineRoot(session.project.doc);
  const working = structuredClone(readTimeline(session.project.doc));
  const usedIds = new Set<string>([
    ...working.tracks.map((t) => t.id),
    ...working.clips.map((c) => c.id),
  ]);

  let track: Track | undefined = request.place.track
    ? working.tracks.find((t) => t.id === request.place!.track)
    : working.tracks.find((t) => t.kind === kind && !t.locked);

  if (track) {
    if (track.locked) throw new HostError("invalid_arguments", "Target audio track is locked.");
    if (track.kind !== "music" && track.kind !== "voice" && track.kind !== "sfx") {
      throw new HostError("invalid_arguments", "Pending audio can only be placed on an audio track.");
    }
  } else {
    const trackKind: TrackKind = kind;
    const id = allocTimelineId(usedIds, request.place.track);
    const label = `${trackKind[0]!.toUpperCase()}${trackKind.slice(1)} ${working.tracks.length + 1}`;
    track = { id, kind: trackKind, name: label, order: working.tracks.length, muted: false, locked: false, gainDb: 0 };
    working.tracks.push(track);
  }

  const siblings = working.clips.filter((c) => c.track === track.id).sort((a, b) => a.start - b.start);
  let startF = request.place.start === "end" ? timelineDurationFrames(siblings) : (request.place.start ?? 0);
  const fps = working.settings.fps;
  const estSeconds =
    typeof request.params?.length_s === "number" && request.params.length_s > 0
      ? request.params.length_s
      : kind === "voice" && request.text
        ? Math.max(2, Math.round(request.text.trim().split(/\s+/).filter(Boolean).length / 2.5))
        : 15;
  const durF = Math.max(1, msToFrames(estSeconds * 1000, fps));
  for (const existing of siblings) {
    if (startF < existing.start + existing.dur && startF + durF > existing.start) {
      startF = existing.start + existing.dur;
    }
  }

  const clipId = allocTimelineId(usedIds);
  const rawLabel = (kind === "voice" ? request.text : request.prompt) ?? kind;
  const name = rawLabel.split(/\s+/).filter(Boolean).slice(0, 4).join(" ") || "Audio";
  const pendingClip: MediaClip = {
    id: clipId, type: "media", mediaKind: "audio", track: track.id, start: startF, dur: durF,
    name, pending: generationId, src: null, inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0,
    fit: "cover", muteSource: false,
  };
  working.clips.push(pendingClip);
  const violations = validate(working, { blobBytes: mediaByteSizes(session.project) });
  if (violations.length > 0) throw new HostError("invalid_arguments", violations[0]!.message);
  applyTimelineState(session.project.doc, working);
  return clipId;
}

export function settlePendingTimelineClips(
  session: ProjectSession,
  generationId: string,
  output: { hash: string; ext: string; width?: number; height?: number } | undefined,
  nodeId?: string,
): void {
  if (!output || !hasTimeline(session.project.doc)) return;
  const timeline = readTimeline(session.project.doc);
  const targets = timeline.clips.filter((c) => c.pending === generationId);
  if (targets.length === 0) return;

  const record = session.project.media.get(output.hash);
  const durationMs =
    record && typeof record.get("durationMs") === "number"
      ? (record.get("durationMs") as number)
      : undefined;
  const hasAudio =
    record && typeof record.get("hasAudio") === "boolean"
      ? (record.get("hasAudio") as boolean)
      : undefined;

  for (const clip of targets) {
    delete clip.pending;
    delete clip.failed;
    if (clip.type === "media") {
      clip.src = {
        hash: output.hash,
        ext: output.ext,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(output.width && output.width > 0 ? { w: output.width } : {}),
        ...(output.height && output.height > 0 ? { h: output.height } : {}),
        ...(hasAudio !== undefined ? { hasAudio } : {}),
        ...(nodeId ? { node: nodeId } : {}),
      };
      if (durationMs !== undefined && clip.mediaKind !== "image") {
        const maxFrames = Math.max(
          1,
          msToFrames((durationMs - clip.inMs) / clip.speed, timeline.settings.fps),
        );
        if (clip.dur > maxFrames) {
          clip.dur = maxFrames;
          clip.fadeInF = Math.min(clip.fadeInF, Math.floor(clip.dur / 2));
          clip.fadeOutF = Math.min(clip.fadeOutF, Math.floor(clip.dur / 2));
        }
      }
    }
  }
  transact(
    session.project,
    createOrigin({ actor: "system:generation", label: "Fill pending timeline clips" }),
    () => applyTimelineState(session.project.doc, timeline),
  );
}

export function failPendingTimelineClips(session: ProjectSession, generationId: string): void {
  if (!hasTimeline(session.project.doc)) return;
  const timeline = readTimeline(session.project.doc);
  const targets = timeline.clips.filter((c) => c.pending === generationId);
  if (targets.length === 0) return;
  for (const clip of targets) {
    delete clip.pending;
    clip.failed = true;
    if (clip.type === "media") clip.src = null;
  }
  transact(
    session.project,
    createOrigin({ actor: "system:generation", label: "Mark pending timeline clips failed" }),
    () => applyTimelineState(session.project.doc, timeline),
  );
}

export async function copyTimelineBlobsOnDuplicate(
  session: ProjectSession,
  snapshot: ProjectDoc,
  stage: DuplicateStage,
): Promise<void> {
  if (!hasTimeline(snapshot.doc)) return;
  const copied = new Set(snapshot.media.keys());
  for (const ref of timelineReferencedSources(readTimeline(snapshot.doc))) {
    if (copied.has(ref.hash)) continue;
    copied.add(ref.hash);
    if (!/^[a-f0-9]{40}$/u.test(ref.hash) || !/^[a-z0-9]{1,8}$/u.test(ref.ext)) {
      throw new HostError("invalid_arguments", "Timeline blob reference is invalid.");
    }
    const file = `media/${ref.hash.slice(0, 2)}/${ref.hash}.${ref.ext}`;
    const bytes = await readBytes(session.dir, file, MAX_MEDIA_FILE_BYTES, true);
    if (!bytes || computeImageHash(bytes) !== ref.hash) {
      throw new HostError("invalid_arguments", "A timeline blob is missing or changed.");
    }
    await stage.writeMedia(file, bytes);
  }
}
