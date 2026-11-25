import { randomBytes } from "node:crypto";
import { computeImageHash } from "@exec-studio/scene-graph";
import {
  applyTimelineState,
  hasTimeline,
  readTimeline,
  timelineReferencedSources,
} from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { createOrigin, transact, type ProjectDoc } from "@exec-studio/sync";
import {
  formatTimelineId,
  isValidTimelineId,
  MAX_DURATION_SEC,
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
import type { GenerationOutput, GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { mediaByteSizes } from "./timeline-validate";
import { getRememberedGeneration, placementOf } from "./generation-state";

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

export interface PlacedPendingAudioClip {
  clipId: string;
  initialDur: number;
  createdTrackId?: string;
}

export function placePendingAudioTimelineClip(
  session: ProjectSession,
  generationId: string,
  request: GenerationRequest,
): PlacedPendingAudioClip {
  const kind = request.kind;
  if (!request.place || (kind !== "music" && kind !== "voice" && kind !== "sfx")) {
    throw new HostError("invalid_arguments", "Choose where to place the audio on the timeline.");
  }
  const working = structuredClone(readTimeline(session.project.doc));
  const usedIds = new Set<string>([
    ...working.tracks.map((t) => t.id),
    ...working.clips.map((c) => c.id),
  ]);

  let track: Track | undefined = request.place.track
    ? working.tracks.find((t) => t.id === request.place!.track)
    : working.tracks.find((t) => t.kind === kind && !t.locked);

  let createdTrackId: string | undefined;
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
    createdTrackId = id;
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
  return { clipId, initialDur: durF, ...(createdTrackId ? { createdTrackId } : {}) };
}

export function rearmPendingAudioTimelineClip(
  session: ProjectSession,
  clipId: string,
  generationId: string,
  priorInitialDur?: number,
): { clipId: string; initialDur: number } {
  const timeline = readTimeline(session.project.doc);
  const clip = timeline.clips.find((item) => item.id === clipId);
  if (!clip || clip.type !== "media" || clip.mediaKind !== "audio" || !clip.failed || clip.pending || clip.src) {
    throw new HostError("conflict", "The failed audio clip changed. Generate audio again.");
  }
  if (timeline.tracks.find((track) => track.id === clip.track)?.locked) {
    throw new HostError("invalid_arguments", "Target audio track is locked.");
  }
  delete clip.failed;
  clip.pending = generationId;
  applyTimelineState(session.project.doc, timeline);
  return { clipId, initialDur: priorInitialDur ?? clip.dur };
}

export function settlePendingTimelineClips(
  session: ProjectSession,
  generationId: string,
  output: GenerationOutput | undefined,
  nodeId?: string,
  options?: { initialDur?: number; inTx?: boolean },
): void {
  if (!output || !hasTimeline(session.project.doc)) return;
  const timeline = readTimeline(session.project.doc);
  const targets = timeline.clips.filter((c) => c.pending === generationId);
  if (targets.length === 0) return;

  const genRecord = session.project.generations.get(generationId);
  const initialDur =
    options?.initialDur ??
    (genRecord ? placementOf(genRecord).initialDur : getRememberedGeneration(session, generationId)?.initialDur);
  const record = session.project.media.get(output.hash);
  const storedDuration = record?.get("durationMs");
  const durationMs = typeof storedDuration === "number"
    ? storedDuration
    : output.kind === "audio" ? output.durationMs : undefined;
  const trimOutMs = output.kind === "audio" ? output.trimOutMs : undefined;
  const fadeOutMs = output.kind === "audio" ? output.fadeOutMs : undefined;
  const hasAudio =
    record && typeof record.get("hasAudio") === "boolean"
      ? (record.get("hasAudio") as boolean)
      : undefined;
  const fps = timeline.settings.fps;
  const maxTimelineF = MAX_DURATION_SEC * fps;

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
        const endMs = Math.min(durationMs, trimOutMs ?? durationMs);
        const maxFrames = Math.max(1, msToFrames((endMs - clip.inMs) / clip.speed, fps));
        if (clip.dur > maxFrames) {
          clip.dur = maxFrames;
        } else if (
          maxFrames > clip.dur &&
          initialDur !== undefined &&
          clip.dur === initialDur &&
          clip.inMs === 0
        ) {
          let nextStart = maxTimelineF;
          for (const other of timeline.clips) {
            if (other.id !== clip.id && other.track === clip.track && other.start > clip.start) {
              nextStart = Math.min(nextStart, other.start);
            }
          }
          const expanded = Math.min(maxFrames, nextStart - clip.start);
          if (expanded > clip.dur) clip.dur = expanded;
        }
        clip.fadeInF = Math.min(clip.fadeInF, Math.floor(clip.dur / 2));
        clip.fadeOutF = Math.min(clip.fadeOutF, Math.floor(clip.dur / 2));
        if (fadeOutMs !== undefined) {
          clip.fadeOutF = Math.min(Math.floor(clip.dur / 2), msToFrames(fadeOutMs / clip.speed, fps));
        }
      }
    }
  }
  if (options?.inTx) {
    applyTimelineState(session.project.doc, timeline);
  } else {
    transact(
      session.project,
      createOrigin({ actor: "system:generation", label: "Fill pending timeline clips" }),
      () => applyTimelineState(session.project.doc, timeline),
    );
  }
}

export function failPendingTimelineClips(session: ProjectSession, generationId: string, inTx = false): void {
  if (!hasTimeline(session.project.doc)) return;
  const timeline = readTimeline(session.project.doc);
  const targets = timeline.clips.filter((c) => c.pending === generationId);
  if (targets.length === 0) return;
  for (const clip of targets) {
    delete clip.pending;
    clip.failed = true;
    if (clip.type === "media") clip.src = null;
  }
  if (inTx) {
    applyTimelineState(session.project.doc, timeline);
  } else {
    transact(
      session.project,
      createOrigin({ actor: "system:generation", label: "Mark pending timeline clips failed" }),
      () => applyTimelineState(session.project.doc, timeline),
    );
  }
}

export function cancelPendingTimelineClips(
  session: ProjectSession,
  generationId: string,
  createdTrackId?: string,
  inTx = false,
): void {
  if (!hasTimeline(session.project.doc)) return;
  const timeline = readTimeline(session.project.doc);
  const remaining = timeline.clips.filter((c) => c.pending !== generationId);
  const removedClip = remaining.length !== timeline.clips.length;
  let removedTrack = false;
  if (createdTrackId && !remaining.some((c) => c.track === createdTrackId)) {
    const nextTracks = timeline.tracks.filter((t) => t.id !== createdTrackId);
    if (nextTracks.length !== timeline.tracks.length) {
      nextTracks.forEach((t, idx) => { t.order = idx; });
      timeline.tracks = nextTracks;
      removedTrack = true;
    }
  }
  if (!removedClip && !removedTrack) return;
  timeline.clips = remaining;
  if (inTx) {
    applyTimelineState(session.project.doc, timeline);
  } else {
    transact(
      session.project,
      createOrigin({ actor: "system:generation", label: "Remove cancelled pending timeline clips" }),
      () => applyTimelineState(session.project.doc, timeline),
    );
  }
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
