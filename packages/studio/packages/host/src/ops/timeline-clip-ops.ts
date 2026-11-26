import {
  framesToMs,
  isClipKindAllowedOnTrack,
  timelineDurationFrames,
  type Clip,
  type MediaClipPatch,
  type Timeline,
  type TimelineOp,
  type Track,
} from "exec-video/model";
import type { ProjectSession } from "../session";
import { validateMotionParams } from "./motion-contract";
import { resolveMotionImageAssets } from "./motion-uidemo";
import {
  applyRippleRemoveShift,
  clampMediaClipFades,
  clampMediaClipToSource,
} from "./ops-helpers";
import { buildPlacedClip, failOp, OpFailure, requireTrack, resolveOpSource, type RawMediaSourceRef } from "./timeline-place";
import { applySceneEdit, changesScenePhase } from "./timeline-scene";
import { applySequencePlaceOp, type SequencePlaceInput } from "./timeline-sequence";

export { buildPlacedClip, failOp, OpFailure, requireTrack };

const PATCH_KEYS = new Set([
  "gain", "fadeInF", "fadeOutF", "speed", "fit", "muteSource", "name", "transition", "stillMotion", "params",
  "style", "position", "scale", "colorToken", "words", "scene",
]);
const CAPTION_STYLES = new Set(["pop", "karaoke", "lines", "minimal"]);
const CAPTION_POSITIONS = new Set(["top", "center", "bottom"]);

function requireClip(clips: Clip[], tracks: Track[], id: string): { clip: Clip; track: Track } {
  const clip = clips.find((c) => c.id === id);
  if (!clip) failOp("not_found", `Clip "${id}" was not found.`);
  return { clip, track: requireTrack(tracks, clip.track, true) };
}

/**
 * Legacy editable scenes stretch their animation over the visible length. Pin the authored length before
 * any edit that shortens the clip, so both halves of a split or a trim keep the original poses.
 */
function pinLegacyMotionSource(clip: Clip, fps: Timeline["settings"]["fps"]): void {
  if (clip.type !== "motion" || clip.sourceDurationMs !== undefined) return;
  clip.sourceDurationMs = (clip.inMs ?? 0) + (clip.dur * 1000) / fps;
}

function shiftMotionInMs(inMs: number | undefined, frames: number, fps: Timeline["settings"]["fps"]): number {
  return Math.round(((inMs ?? 0) + (frames * 1000) / fps) * 1000) / 1000;
}

export interface ClipOpBatchMeta {
  touchedTracks: Set<string>;
  explicitTransitions: Set<string>;
}

export function applyClipOp(
  session: ProjectSession,
  working: Timeline,
  usedIds: Set<string>,
  allocId: (requested?: string) => string,
  op: Exclude<TimelineOp, { op: "track_add" | "track_set" | "track_move" | "track_remove" | "settings" }>,
  created: string[],
  changed: Set<string>,
  pendingBlobs?: Map<string, string>,
  meta?: ClipOpBatchMeta,
): void {
  switch (op.op) {
    case "place": {
      const track = requireTrack(working.tracks, op.track, true);
      if (op.from_nodes !== undefined || ("from_media" in op && op.from_media !== undefined)) {
        applySequencePlaceOp(session, working, allocId, track, op as SequencePlaceInput, created);
        return;
      }
      if (!op.clip) failOp("invalid_op", "Place operation requires clip or from_nodes.");
      const trackClips = working.clips.filter((c) => c.track === track.id);
      const rawStart = op.start ?? ("start" in op.clip && (typeof op.clip.start === "number" || op.clip.start === "end") ? op.clip.start : undefined);
      const clipInput = op.clip.dur === undefined && "dur" in op && typeof op.dur === "number" ? { ...op.clip, dur: op.dur } : op.clip;
      let startF = 0;
      if (rawStart === "end") {
        const endF = timelineDurationFrames(trackClips);
        const trFrames = clipInput.type === "media" && clipInput.transition ? clipInput.transition.frames : 0;
        startF = trackClips.length > 0 && trFrames > 0 ? Math.max(0, endF - trFrames) : endF;
      } else if (typeof rawStart === "number" && Number.isInteger(rawStart) && rawStart >= 0) {
        startF = rawStart;
      } else failOp("invalid_op", "Clip start must be a non-negative integer frame or 'end'.");
      const placed = buildPlacedClip(session, allocId, track, startF, clipInput, working.settings, pendingBlobs);
      if (placed.type === "media" && placed.transition) meta?.explicitTransitions.add(placed.id);
      working.clips.push(placed);
      created.push(placed.id);
      return;
    }
    case "move": {
      if (op.start === undefined && op.track === undefined) failOp("invalid_op", "Move requires start or track.");
      const { clip } = requireClip(working.clips, working.tracks, op.id);
      const prevTrack = clip.track;
      if (op.track !== undefined) {
        const dst = requireTrack(working.tracks, op.track, true);
        if (!isClipKindAllowedOnTrack(clip, dst.kind)) failOp("track_kind", `Clip "${clip.id}" cannot move to ${dst.kind} track.`);
        clip.track = dst.id;
      }
      if (op.start !== undefined) {
        if (!Number.isInteger(op.start) || op.start < 0) failOp("invalid_op", "Move start must be non-negative.");
        clip.start = op.start;
      }
      meta?.touchedTracks.add(prevTrack);
      meta?.touchedTracks.add(clip.track);
      changed.add(clip.id);
      return;
    }
    case "trim": {
      if (!Number.isInteger(op.to) || op.to < 0) failOp("invalid_op", "Trim frame must be non-negative.");
      const { clip } = requireClip(working.clips, working.tracks, op.id);
      const oldEnd = clip.start + clip.dur;
      if (clip.type === "motion" && (op.edge === "start" || op.to < oldEnd)) pinLegacyMotionSource(clip, working.settings.fps);
      if (op.edge === "start") {
        if (op.to >= oldEnd) failOp("invalid_op", "Start trim exceeds clip end.");
        if (clip.type === "media") {
          const deltaMs = Math.round(framesToMs(op.to - clip.start, working.settings.fps) * clip.speed);
          if (clip.inMs + deltaMs < 0) failOp("invalid_op", "Start trim precedes media start.");
          clip.inMs += deltaMs;
        } else if (clip.type === "motion") {
          const nextInMs = shiftMotionInMs(clip.inMs, op.to - clip.start, working.settings.fps);
          if (nextInMs < 0) failOp("invalid_op", "Start trim precedes motion start.");
          if (nextInMs !== 0 || clip.inMs !== undefined) clip.inMs = nextInMs;
        }
        clip.dur = oldEnd - op.to;
        clip.start = op.to;
      } else if (op.edge === "end") {
        if (op.to <= clip.start) failOp("invalid_op", "End trim precedes clip start.");
        if (clip.type === "motion" && clip.sourceDurationMs !== undefined && op.to > oldEnd) {
          const lastSample = (clip.inMs ?? 0) + ((op.to - clip.start - 1) * 1000) / working.settings.fps;
          if (lastSample >= clip.sourceDurationMs) failOp("invalid_op", "End trim extends past the end of the source scene.");
        }
        clip.dur = op.to - clip.start;
      } else failOp("invalid_op", "Trim edge must be 'start' or 'end'.");
      if (clip.type === "media") clampMediaClipFades(clip);
      meta?.touchedTracks.add(clip.track);
      changed.add(clip.id);
      return;
    }
    case "split": {
      const { clip } = requireClip(working.clips, working.tracks, op.id);
      if (!Number.isInteger(op.at) || op.at <= clip.start || op.at >= clip.start + clip.dur) {
        failOp("invalid_op", "Split point must lie strictly inside the clip.");
      }
      if (op.right_id !== undefined && typeof op.right_id !== "string") failOp("invalid_op", "Split right_id must be a timeline id.");
      pinLegacyMotionSource(clip, working.settings.fps);
      const leftDur = op.at - clip.start;
      const rightDur = clip.start + clip.dur - op.at;
      const right = structuredClone(clip);
      right.id = allocId(op.right_id);
      right.start = op.at;
      right.dur = rightDur;
      clip.dur = leftDur;
      if (clip.type === "media" && right.type === "media") {
        clip.fadeOutF = 0;
        clip.fadeInF = Math.min(clip.fadeInF, Math.floor(leftDur / 2));
        right.inMs = clip.inMs + Math.round(framesToMs(leftDur, working.settings.fps) * clip.speed);
        right.fadeInF = 0;
        right.fadeOutF = Math.min(right.fadeOutF, Math.floor(rightDur / 2));
        delete right.transition;
      } else if (clip.type === "motion" && right.type === "motion") {
        right.inMs = shiftMotionInMs(clip.inMs, leftDur, working.settings.fps);
      } else if (clip.type === "caption" && right.type === "caption") {
        const cutMs = framesToMs(leftDur, working.settings.fps);
        clip.words = clip.words.filter((w) => w.ms < cutMs);
        right.words = right.words.filter((w) => w.ms >= cutMs).map((w) => ({ ...w, ms: w.ms - cutMs }));
      }
      working.clips.push(right);
      created.push(right.id);
      meta?.touchedTracks.add(clip.track);
      changed.add(clip.id);
      return;
    }
    case "remove": {
      const { clip } = requireClip(working.clips, working.tracks, op.id);
      working.clips.splice(working.clips.indexOf(clip), 1);
      usedIds.delete(clip.id);
      changed.add(clip.id);
      if (op.ripple) {
        const remaining = working.clips.filter((c) => c.track === clip.track);
        applyRippleRemoveShift(working, clip, remaining, changed);
      }
      meta?.touchedTracks.add(clip.track);
      return;
    }
    case "duplicate": {
      const { clip } = requireClip(working.clips, working.tracks, op.id);
      const start = op.start ?? clip.start + clip.dur;
      if (!Number.isInteger(start) || start < 0) failOp("invalid_op", "Duplicate start must be non-negative.");
      const copy = structuredClone(clip);
      copy.id = allocId();
      copy.start = start;
      if (copy.type === "media") delete copy.transition;
      working.clips.push(copy);
      created.push(copy.id);
      return;
    }
    case "set": {
      const { clip } = requireClip(working.clips, working.tracks, op.id);
      const patch = op.patch as MediaClipPatch;
      if (!patch || typeof patch !== "object" || Object.keys(patch).length === 0) failOp("invalid_op", "Set patch cannot be empty.");
      for (const k of Object.keys(patch)) if (!PATCH_KEYS.has(k)) failOp("invalid_op", `Unknown patch key "${k}".`);
      if (patch.name !== undefined) clip.name = patch.name;
      if (patch.scene !== undefined) {
        if (clip.type !== "motion") failOp("invalid_op", "Only motion clips have scene layers.");
        applySceneEdit(session, clip, patch.scene);
      }
      if (patch.params !== undefined) {
        if (clip.type !== "motion") failOp("invalid_op", "Only motion clips accept params.");
        if (changesScenePhase(clip, patch.params.phase)) failOp("invalid_op", "This template scene has a fixed chapter.");
        const merged = { ...clip.params, ...patch.params };
        if (clip.paramDefs.length > 0) {
          const check = validateMotionParams(clip.paramDefs, merged);
          if (!check.ok) failOp("violation", check.findings[0]?.message ?? "Motion parameters are invalid.");
          clip.params = check.params;
          clip.assets = resolveMotionImageAssets(session, clip.paramDefs, clip.params, clip.assets);
        } else {
          clip.params = merged;
        }
      }
      const captionKeys = ["style", "position", "scale", "colorToken", "words"] as const;
      if (captionKeys.some((k) => patch[k] !== undefined)) {
        if (clip.type !== "caption") failOp("invalid_op", "Caption properties apply only to caption clips.");
        if (patch.style !== undefined) {
          if (!CAPTION_STYLES.has(patch.style)) failOp("invalid_op", "Invalid caption style.");
          clip.style = patch.style;
        }
        if (patch.position !== undefined) {
          if (!CAPTION_POSITIONS.has(patch.position)) failOp("invalid_op", "Invalid caption position.");
          clip.position = patch.position;
        }
        if (patch.scale !== undefined) clip.scale = patch.scale;
        if (patch.colorToken !== undefined) {
          if (typeof patch.colorToken !== "string" || !patch.colorToken.trim() || patch.colorToken.length > 64) {
            failOp("invalid_op", "Invalid caption color token.");
          }
          clip.colorToken = patch.colorToken;
        }
        if (patch.words !== undefined) {
          const badWord = !Array.isArray(patch.words) || patch.words.some((w) =>
            !w || typeof w !== "object" || typeof w.ms !== "number" || !Number.isFinite(w.ms) || w.ms < 0 ||
            typeof w.dur !== "number" || !Number.isFinite(w.dur) || w.dur < 1 || typeof w.text !== "string");
          if (badWord) failOp("invalid_op", "Invalid caption words array.");
          clip.words = patch.words.map((w) => ({ ms: Math.round(w.ms), dur: Math.max(1, Math.round(w.dur)), text: w.text }));
        }
      }
      const mediaKeys = ["gain", "fadeInF", "fadeOutF", "speed", "fit", "muteSource", "transition", "stillMotion"] as const;
      if (mediaKeys.some((k) => patch[k] !== undefined)) {
        if (clip.type !== "media") failOp("invalid_op", "Media properties apply only to media clips.");
        Object.assign(clip, {
          ...(patch.gain !== undefined ? { gain: patch.gain } : {}),
          ...(patch.fadeInF !== undefined ? { fadeInF: patch.fadeInF } : {}),
          ...(patch.fadeOutF !== undefined ? { fadeOutF: patch.fadeOutF } : {}),
          ...(patch.speed !== undefined ? { speed: patch.speed } : {}),
          ...(patch.fit !== undefined ? { fit: patch.fit } : {}),
          ...(patch.muteSource !== undefined ? { muteSource: patch.muteSource } : {}),
          ...(patch.stillMotion !== undefined ? { stillMotion: patch.stillMotion } : {}),
        });
        if (patch.transition === null) delete clip.transition;
        else if (patch.transition !== undefined) {
          clip.transition = structuredClone(patch.transition);
          meta?.explicitTransitions.add(clip.id);
        }
        if (patch.speed !== undefined && clampMediaClipToSource(clip, working.settings.fps)) {
          meta?.touchedTracks.add(clip.track);
        }
      }
      changed.add(clip.id);
      return;
    }
    case "replace_source": {
      const { clip, track } = requireClip(working.clips, working.tracks, op.id);
      if (clip.type !== "media") failOp("invalid_op", "Only media clips support replace_source.");
      if (!op.src || (typeof op.src !== "object" && typeof op.src !== "string")) {
        failOp("invalid_op", "Replacement source is required.");
      }
      const resolved = resolveOpSource(session, op.src as RawMediaSourceRef);
      if (!isClipKindAllowedOnTrack({ ...clip, mediaKind: resolved.mediaKind, src: resolved.src }, track.kind)) {
        failOp("track_kind", `Source kind "${resolved.mediaKind}" cannot live on ${track.kind} track.`);
      }
      const prevDur = clip.dur;
      clip.mediaKind = resolved.mediaKind;
      clip.src = resolved.src;
      if (clip.mediaKind !== "image") delete clip.stillMotion;
      delete clip.pending;
      delete clip.failed;
      if (!op.keepTrim) clip.inMs = 0;
      clampMediaClipToSource(clip, working.settings.fps);
      if (clip.dur !== prevDur) meta?.touchedTracks.add(clip.track);
      changed.add(clip.id);
      return;
    }
    default:
      failOp("invalid_op", `Unknown timeline operation "${String((op as { op?: unknown })?.op)}".`);
  }
}
