import {
  applyTimelineState,
  ensureTimelineRoot,
  readTimeline,
} from "@exec-studio/project";
import { createOrigin, transact, type Origin } from "@exec-studio/sync";
import {
  framesToMs,
  msToFrames,
  SHA1_HEX_RE,
  validate,
  type CaptionClip,
} from "exec-video/model";
import { HostError } from "../errors";
import type { TranscribeCompletePayload } from "../generation-schema";
import type { GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { assertCapacity, newRecord } from "./generation-record";
import { generationChanged } from "./generation-state";
import { mediaKindOf } from "./media";
import { allocTimelineId } from "./timeline-pending";
import { mediaByteSizes } from "./timeline-validate";

export interface TranscribeSourceSpec {
  hash: string;
  ext: string;
  inMs: number;
  durationMs: number;
  speed: number;
  startF: number;
  durF: number;
  toCaptions: boolean;
  language?: string;
}

function resolveTranscribeSource(session: ProjectSession, request: GenerationRequest): TranscribeSourceSpec {
  const timeline = readTimeline(session.project.doc);
  const fps = timeline.settings.fps;
  const toCaptions = request.to_captions ?? true;

  if (request.clip) {
    const clip = timeline.clips.find((c) => c.id === request.clip);
    if (!clip) throw new HostError("not_found", "That timeline clip was not found.");
    if (clip.type !== "media" || clip.pending || clip.failed || !clip.src) {
      throw new HostError("invalid_arguments", "Choose a ready audio or video clip with speech.");
    }
    const record = session.project.media.get(clip.src.hash);
    if (!record) throw new HostError("not_found", "That media item was not found.");
    const kind = mediaKindOf(record);
    const hasAudio = clip.src.hasAudio ?? (record.get("hasAudio") !== false);
    if (kind === "image" || (kind === "video" && (clip.muteSource || !hasAudio))) {
      throw new HostError("invalid_arguments", "This clip has no audible audio track to transcribe.");
    }
    const durationMs = Math.max(1, Math.round(framesToMs(clip.dur, fps) * clip.speed));
    return {
      hash: clip.src.hash,
      ext: clip.src.ext,
      inMs: clip.inMs,
      durationMs,
      speed: clip.speed,
      startF: clip.start,
      durF: clip.dur,
      toCaptions,
      ...(request.language ? { language: request.language } : {}),
    };
  }

  const node = request.node ? session.editor.graph.getNode(request.node) : undefined;
  if (!node) {
    const hashCandidate = request.node?.startsWith("media:") ? request.node.slice(6) : request.node;
    const mediaRec = hashCandidate && SHA1_HEX_RE.test(hashCandidate) ? session.project.media.get(hashCandidate) : undefined;
    if (!mediaRec) throw new HostError("not_found", "That media item was not found.");
    const kind = mediaKindOf(mediaRec);
    const hasAudio = mediaRec.get("hasAudio") !== false;
    if (kind === "image" || (kind === "video" && !hasAudio)) {
      throw new HostError("invalid_arguments", "This media item has no audio track to transcribe.");
    }
    const durationMs = Math.max(1, Math.round(Number(mediaRec.get("durationMs") ?? 1000)));
    return {
      hash: hashCandidate!,
      ext: String(mediaRec.get("ext")),
      inMs: 0,
      durationMs,
      speed: 1,
      startF: 0,
      durF: Math.max(1, msToFrames(durationMs, fps)),
      toCaptions,
      ...(request.language ? { language: request.language } : {}),
    };
  }
  if (!node.media || node.media.pending || !node.media.hash || !node.media.ext) {
    throw new HostError("invalid_arguments", "Choose a canvas audio or video layer with speech.");
  }
  const record = session.project.media.get(node.media.hash);
  if (!record) throw new HostError("not_found", "That media item was not found.");
  const kind = mediaKindOf(record);
  const hasAudio = node.media.hasAudio ?? (record.get("hasAudio") !== false);
  if (kind === "image" || (kind === "video" && !hasAudio)) {
    throw new HostError("invalid_arguments", "This layer has no audio track to transcribe.");
  }
  const durationMs = Math.max(
    1,
    Math.round(Number(node.media.durationMs ?? record.get("durationMs") ?? 1000)),
  );
  return {
    hash: node.media.hash,
    ext: node.media.ext,
    inMs: 0,
    durationMs,
    speed: 1,
    startF: 0,
    durF: Math.max(1, msToFrames(durationMs, fps)),
    toCaptions,
    ...(request.language ? { language: request.language } : {}),
  };
}

export function beginTranscribeGeneration(
  session: ProjectSession,
  generationId: string,
  request: GenerationRequest,
  origin: Origin,
) {
  assertCapacity(session, generationId);
  const source = resolveTranscribeSource(session, request);
  const record = newRecord(session, generationId, origin, request, [], {
    mode: "transcribe",
    placeholders: [],
    source,
  });
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Start transcription" }),
    () => {
      session.project.generations.set(generationId, record);
    },
  );
  generationChanged(session, generationId, record);
  return {
    placeholders: [] as string[],
    refs: [] as Array<{ hash: string; ext: string }>,
    filled: [] as Array<{ id: string; name: string; type: string }>,
    transcribeSource: {
      hash: source.hash,
      ext: source.ext,
      inMs: source.inMs,
      durationMs: source.durationMs,
      speed: source.speed,
      toCaptions: source.toCaptions,
      ...(source.language ? { language: source.language } : {}),
    },
  };
}

export function completeTranscribeGeneration(
  session: ProjectSession,
  id: string,
  transcribe: TranscribeCompletePayload,
  costUsd?: string,
) {
  const record = session.project.generations.get(id);
  if (!record) throw new HostError("not_found", "Transcription request does not exist.");
  if (!["pending", "running"].includes(String(record.get("state")))) {
    throw new HostError("conflict", "Transcription request is already finished.");
  }
  const placement = record.get("placement") as { source?: TranscribeSourceSpec } | undefined;
  const source = placement?.source;
  const actor = String(record.get("actor"));
  const runId = record.get("runId") as string | undefined;
  const clientId = record.get("clientId") as string | undefined;
  let captionClipId: string | undefined;

  if (source?.toCaptions) {
    ensureTimelineRoot(session.project.doc);
    const working = structuredClone(readTimeline(session.project.doc));
    const usedIds = new Set<string>([
      ...working.tracks.map((t) => t.id),
      ...working.clips.map((c) => c.id),
    ]);
    const endF = source.startF + source.durF;
    let capTrack = working.tracks.find(
      (t) =>
        t.kind === "caption" &&
        !t.locked &&
        !working.clips.some((c) => c.track === t.id && source.startF < c.start + c.dur && endF > c.start),
    );
    if (!capTrack) {
      const trackId = allocTimelineId(usedIds);
      capTrack = { id: trackId, kind: "caption", name: "Captions", order: 0, muted: false, locked: false, gainDb: 0 };
      working.tracks.push(capTrack);
      working.tracks.forEach((t, idx) => { t.order = idx; });
    }
    captionClipId = allocTimelineId(usedIds);
    const clip: CaptionClip = {
      id: captionClipId,
      type: "caption",
      track: capTrack.id,
      start: source.startF,
      dur: Math.max(1, source.durF),
      name: "Captions",
      words: transcribe.words.map((w) => ({ ms: w.ms, dur: w.dur, text: w.text })),
      style: "pop",
      position: "bottom",
      scale: 1,
      colorToken: "text-primary",
    };
    working.clips.push(clip);
    const violations = validate(working, { blobBytes: mediaByteSizes(session.project) });
    if (violations.length > 0) throw new HostError("invalid_arguments", violations[0]!.message);

    const editOrigin = createOrigin({ actor, clientId, runId, label: "Create captions" });
    const commitTimeline = () =>
      transact(session.project, editOrigin, () => applyTimelineState(session.project.doc, working));

    if (clientId && session.clients.has(clientId)) {
      session.personHistory.boundary(clientId, commitTimeline);
    } else if (actor.startsWith("agent:")) {
      const manager = session.history.forActor(actor, { runId });
      manager.stopCapturing();
      try { commitTimeline(); } finally { manager.stopCapturing(); }
    } else {
      commitTimeline();
    }
  }

  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Finish transcription" }),
    () => {
      record.set("state", "done");
      record.set("done", 1);
      record.set("words", transcribe.words);
      if (transcribe.language) record.set("language", transcribe.language);
      if (captionClipId) record.set("captionClipId", captionClipId);
      if (costUsd !== undefined) record.set("costUsd", costUsd);
    },
  );
  generationChanged(session, id, record);
  return { nodeIds: [] as string[], ...(captionClipId ? { captionClipId } : {}) };
}
