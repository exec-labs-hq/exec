import { ensureTimelineRoot, readTimeline } from "@exec-studio/project";
import { createOrigin, transact, type Origin } from "@exec-studio/sync";
import { assertPageEditable } from "../admission";
import { HostError } from "../errors";
import type { GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { newRecord } from "./generation-record";
import { generationChanged, placementOf, rememberGeneration } from "./generation-state";
import { mediaKindOf } from "./media";
import { placePendingAudioTimelineClip, rearmPendingAudioTimelineClip } from "./timeline-pending";

export function isGeneratedAudio(request: GenerationRequest): boolean {
  return request.kind === "music" || request.kind === "voice" || request.kind === "sfx";
}

export function resolveAudioRefs(session: ProjectSession, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const { clips } = readTimeline(session.project.doc);
  return ids.map((id) => {
    const clip = clips.find((item) => item.id === id);
    const src = clip?.type === "media" && clip.mediaKind === "audio" && !clip.pending && !clip.failed ? clip.src : null;
    const media = src && session.project.media.get(src.hash);
    if (!src || !media || mediaKindOf(media) !== "audio" || media.get("ext") !== src.ext) {
      throw new HostError("invalid_arguments", "Choose a ready timeline audio clip as a voice reference.");
    }
    return { hash: src.hash, ext: src.ext, kind: "audio" as const };
  });
}

export function beginTimelineAudio(
  session: ProjectSession,
  generationId: string,
  request: GenerationRequest,
  origin: Origin,
  retry?: { readonly id: string; readonly clip: string | undefined },
) {
  if (!request.place || (!retry && (request.near || request.group || request.at))) {
    throw new HostError("invalid_arguments", "Choose where to place the audio on the timeline.");
  }
  const pageId = (origin.runId && session.runs.get(origin.runId)?.pageId)
    || (origin.clientId && session.client(origin.clientId).viewport?.pageId)
    || session.editor.state.currentPageId;
  assertPageEditable(session, pageId);
  session.reservations.check(origin.actor, { page: pageId });
  const refs = resolveAudioRefs(session, request.refs);
  const editOrigin = createOrigin({ ...origin, label: "Generate timeline audio" });
  // Register the timeline root before creating the actor's undo manager.
  ensureTimelineRoot(session.project.doc);
  const priorSource = retry?.id ? session.project.generations.get(retry.id) : undefined;
  const priorInitialDur = priorSource ? placementOf(priorSource).initialDur : undefined;
  const applyTimeline = () => transact(session.project, editOrigin, () =>
    retry?.clip
      ? rearmPendingAudioTimelineClip(session, retry.clip, generationId, priorInitialDur)
      : placePendingAudioTimelineClip(session, generationId, request),
  );
  let placed: { clipId: string; initialDur: number; createdTrackId?: string };
  if (editOrigin.clientId) {
    placed = session.personHistory.boundary(editOrigin.clientId, applyTimeline);
  } else {
    const manager = session.history.forActor(editOrigin.actor, { runId: editOrigin.runId });
    manager.stopCapturing();
    try { placed = applyTimeline(); } finally { manager.stopCapturing(); }
  }
  const placement = {
    mode: "timeline",
    placeholders: [] as string[],
    clip: placed.clipId,
    initialDur: placed.initialDur,
    ...(placed.createdTrackId ? { createdTrack: placed.createdTrackId } : {}),
  };
  const record = newRecord(session, generationId, editOrigin, request, refs, placement, retry?.id);
  transact(
    session.project,
    createOrigin({ actor: "system:generation", label: "Record timeline audio generation" }),
    () => {
      session.project.generations.set(generationId, record);
    },
  );
  rememberGeneration(session, generationId, record);
  generationChanged(session, generationId, record);
  return { placeholders: [], filled: [], clip: placed.clipId, refs };
}
