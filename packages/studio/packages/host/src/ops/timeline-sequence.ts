import {
  msToFrames,
  timelineDurationFrames,
  type ClipTransition,
  type MediaClip,
  type SequencePlaceFields,
  type StillMotion,
  type Timeline,
  type Track,
} from "exec-video/model";
import type { ProjectSession } from "../session";
import { buildPlacedClip, failOp, resolveOpSource, type RawMediaSourceRef } from "./timeline-place";

const DEFAULT_STILL_SECONDS = 3;

export interface SequencePlaceInput extends SequencePlaceFields {
  track: string;
  start: number | "end";
  from_media?: Array<string | RawMediaSourceRef>;
}

export function applySequencePlaceOp(
  session: ProjectSession,
  working: Timeline,
  allocId: (requested?: string) => string,
  track: Track,
  op: SequencePlaceInput,
  created: string[],
): void {
  const rawSources = (op.from_nodes ?? op.from_media) as unknown;
  if (!Array.isArray(rawSources) || rawSources.length === 0 || rawSources.length > 64) {
    failOp("invalid_op", "from_nodes requires 1 to 64 media or node ids.");
  }
  if (op.layout !== undefined && op.layout !== "sequence") {
    failOp("invalid_op", 'Only layout "sequence" is supported with from_nodes.');
  }
  const gapF = op.gap ?? 0;
  if (!Number.isInteger(gapF) || gapF < 0) failOp("invalid_op", "Sequence gap must be a non-negative integer.");

  const trackClips = working.clips.filter((c) => c.track === track.id);
  let cursorF =
    op.start === "end"
      ? timelineDurationFrames(trackClips)
      : typeof op.start === "number" && Number.isInteger(op.start) && op.start >= 0
        ? op.start
        : failOp("invalid_op", "Sequence start must be a non-negative integer frame or 'end'.");

  let targetEndF: number | undefined;
  if (op.fit_to_music !== undefined) {
    const musicClip = working.clips.find((c) => c.id === op.fit_to_music);
    if (!musicClip) failOp("not_found", `Audio clip "${op.fit_to_music}" was not found.`);
    targetEndF = musicClip.start + musicClip.dur;
    if (targetEndF <= cursorF) failOp("invalid_op", "Sequence start is at or past fit_to_music end.");
  }

  const fps = working.settings.fps;
  const builtClips: MediaClip[] = [];
  for (let i = 0; i < rawSources.length; i++) {
    const entry = rawSources[i];
    if (
      (typeof entry !== "string" || !entry.trim()) &&
      (!entry || typeof entry !== "object")
    ) {
      failOp("invalid_op", "Sequence media entry must be a non-empty id or source object.");
    }
    const resolved = resolveOpSource(
      session,
      typeof entry === "string" ? { node: entry.trim() } : (entry as RawMediaSourceRef),
    );
    const defaultStillF = Math.max(1, Math.round(DEFAULT_STILL_SECONDS * fps));
    const baseDur =
      op.dur !== undefined && Number.isInteger(op.dur) && op.dur >= 1
        ? op.dur
        : resolved.mediaKind === "image"
          ? defaultStillF
          : resolved.src.durationMs !== undefined
            ? Math.max(1, msToFrames(resolved.src.durationMs, fps))
            : defaultStillF;

    let clipStart = cursorF;
    let transition: ClipTransition | undefined;
    if (i > 0 && op.transition && gapF === 0 && (track.kind === "video" || track.kind === "overlay")) {
      const prev = builtClips[i - 1]!;
      const maxTr = Math.floor(Math.min(prev.dur, baseDur) / 2);
      if (maxTr >= 1) {
        const frames = Math.max(1, Math.min(maxTr, Math.round(op.transition.frames)));
        clipStart = Math.max(0, prev.start + prev.dur - frames);
        transition = { kind: op.transition.kind, frames };
      }
    }

    const stillMotion: StillMotion | undefined =
      resolved.mediaKind === "image" ? (op.stillMotion ?? undefined) : undefined;
    const placed = buildPlacedClip(session, allocId, track, clipStart, {
      type: "media",
      mediaKind: resolved.mediaKind,
      src: resolved.src,
      dur: baseDur,
      ...(stillMotion !== undefined ? { stillMotion } : {}),
      ...(transition !== undefined ? { transition } : {}),
    }) as MediaClip;
    builtClips.push(placed);
    cursorF = placed.start + placed.dur + gapF;
  }

  let finalClips = builtClips;
  if (targetEndF !== undefined) {
    finalClips = builtClips.filter((c) => c.start < targetEndF);
    while (finalClips.length > 0) {
      const last = finalClips[finalClips.length - 1]!;
      if (last.start + last.dur > targetEndF) {
        const trimmedDur = targetEndF - last.start;
        const prev = finalClips.length >= 2 ? finalClips[finalClips.length - 2] : undefined;
        const minNeeded = last.transition ? last.transition.frames * 2 : 1;
        if (trimmedDur < 1 || (prev && last.transition && trimmedDur < minNeeded && trimmedDur < 2)) {
          finalClips.pop();
          continue;
        }
        last.dur = trimmedDur;
        if (last.transition && prev) {
          const maxTr = Math.floor(Math.min(prev.dur, last.dur) / 2);
          if (maxTr < 1) {
            delete last.transition;
            last.start = prev.start + prev.dur;
            last.dur = Math.max(1, targetEndF - last.start);
          } else if (last.transition.frames > maxTr) {
            last.transition.frames = maxTr;
            last.start = prev.start + prev.dur - maxTr;
            last.dur = targetEndF - last.start;
          }
        }
      } else if (last.start + last.dur < targetEndF && last.mediaKind === "image") {
        last.dur = targetEndF - last.start;
      }
      break;
    }
  }

  for (const clip of finalClips) {
    working.clips.push(clip);
    created.push(clip.id);
  }
}
