import { randomBytes } from "node:crypto";
import { readTimeline } from "@exec-studio/project";
import {
  applyStoryboardEdit,
  formatTimelineId,
  StoryboardError,
  isCssColor,
  isSupportedFps,
  isValidTimelineId,
  timelineDurationFrames,
  validate,
  type Fps,
  type Timeline,
  type TimelineEditError,
  type TimelineOp,
  type Track,
  type TrackKind,
} from "exec-video/model";
import type { ProjectSession } from "../session";
import { reconcileTrackTransitions } from "./ops-helpers";
import { applyClipOp, failOp, OpFailure, requireTrack, type ClipOpBatchMeta } from "./timeline-clip-ops";
import { mediaByteSizes, violationToEditErrorCode } from "./timeline-validate";

export const MAX_TIMELINE_BATCH_OPS = 64;

const TRACK_KINDS = new Set<TrackKind>([
  "video", "overlay", "motion", "music", "voice", "sfx", "caption",
]);

function nextId(used: Set<string>, requested?: string): string {
  if (requested !== undefined) {
    if (!isValidTimelineId(requested) || used.has(requested)) {
      failOp("invalid_op", `Id "${requested}" is invalid or already in use.`);
    }
    used.add(requested);
    return requested;
  }
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = formatTimelineId(randomBytes(12), 12);
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  failOp("limit", "Could not allocate a unique timeline id.");
}

function reindexTracks(tracks: Track[]): void {
  tracks.forEach((track, index) => {
    track.order = index;
  });
}

export function rescaleFps(timeline: Timeline, oldFps: Fps, newFps: Fps): void {
  if (oldFps === newFps) return;
  for (const clip of timeline.clips) {
    clip.start = Math.round((clip.start * newFps) / oldFps);
    clip.dur = Math.max(1, Math.round((clip.dur * newFps) / oldFps));
    if (clip.type === "media") {
      clip.fadeInF = Math.min(Math.floor(clip.dur / 2), Math.round((clip.fadeInF * newFps) / oldFps));
      clip.fadeOutF = Math.min(Math.floor(clip.dur / 2), Math.round((clip.fadeOutF * newFps) / oldFps));
      if (clip.transition) {
        clip.transition.frames = Math.max(
          1,
          Math.min(Math.floor(clip.dur / 2), Math.round((clip.transition.frames * newFps) / oldFps)),
        );
      }
    }
  }
  for (const track of timeline.tracks) {
    if (track.kind !== "video" && track.kind !== "overlay") continue;
    const list = timeline.clips.filter((c) => c.track === track.id).sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!;
      const curr = list[i]!;
      if (curr.type === "media" && curr.transition) {
        const maxTr = Math.floor(Math.min(prev.dur, curr.dur) / 2);
        curr.transition.frames = Math.max(1, Math.min(curr.transition.frames, maxTr));
        curr.start = prev.start + prev.dur - curr.transition.frames;
      }
    }
  }
}

function applySingleOp(
  session: ProjectSession,
  working: Timeline,
  usedIds: Set<string>,
  op: TimelineOp,
  created: string[],
  changed: Set<string>,
  pendingBlobs: Map<string, string>,
  meta: ClipOpBatchMeta,
): void {
  const allocId = (req?: string) => nextId(usedIds, req);
  switch (op.op) {
    case "track_add": {
      if (!TRACK_KINDS.has(op.kind)) failOp("invalid_op", `Invalid track kind "${String(op.kind)}".`);
      const at = op.at ?? working.tracks.length;
      if (!Number.isInteger(at) || at < 0 || at > working.tracks.length) failOp("invalid_op", "Invalid track index.");
      const id = allocId(op.id);
      const label = op.name?.trim() || `${op.kind[0]!.toUpperCase()}${op.kind.slice(1)} ${working.tracks.length + 1}`;
      working.tracks.splice(at, 0, { id, kind: op.kind, name: label, order: at, muted: false, locked: false, gainDb: 0 });
      reindexTracks(working.tracks);
      created.push(id);
      return;
    }
    case "track_set": {
      const track = requireTrack(working.tracks, op.id, false);
      if (op.name !== undefined) {
        if (typeof op.name !== "string" || !op.name.trim() || op.name.length > 256) failOp("invalid_op", "Invalid track name.");
        track.name = op.name;
      }
      if (op.muted !== undefined) track.muted = Boolean(op.muted);
      if (op.locked !== undefined) track.locked = Boolean(op.locked);
      if (op.gainDb !== undefined) track.gainDb = op.gainDb;
      if (op.duck !== undefined) track.duck = Boolean(op.duck);
      if (op.duckDb !== undefined) track.duckDb = op.duckDb;
      changed.add(track.id);
      return;
    }
    case "track_move": {
      const track = requireTrack(working.tracks, op.id, false);
      if (!Number.isInteger(op.to) || op.to < 0 || op.to >= working.tracks.length) failOp("invalid_op", "Invalid track target index.");
      working.tracks.splice(working.tracks.indexOf(track), 1);
      working.tracks.splice(op.to, 0, track);
      reindexTracks(working.tracks);
      changed.add(track.id);
      return;
    }
    case "track_remove": {
      const track = requireTrack(working.tracks, op.id, true);
      if (working.clips.some((c) => c.track === track.id)) failOp("invalid_op", "Only empty tracks can be removed.");
      working.tracks.splice(working.tracks.indexOf(track), 1);
      reindexTracks(working.tracks);
      usedIds.delete(track.id);
      changed.add(track.id);
      return;
    }
    case "settings": {
      const width = op.width ?? working.settings.width;
      const height = op.height ?? working.settings.height;
      const fps = op.fps ?? working.settings.fps;
      const background = op.background === null ? undefined : op.background ?? working.settings.background;
      if (!isSupportedFps(fps) || !Number.isInteger(width) || !Number.isInteger(height) || width < 240 || width > 3840 || height < 240 || height > 3840 || width % 2 !== 0 || height % 2 !== 0) {
        failOp("invalid_op", "Invalid timeline settings.");
      }
      if (background !== undefined && !isCssColor(background)) failOp("invalid_op", "Timeline background must be a plain CSS color.");
      const prevFps = working.settings.fps;
      working.settings = { width, height, fps, ...(background !== undefined && { background }) };
      rescaleFps(working, prevFps, fps);
      return;
    }
    case "storyboard": {
      try {
        working.storyboard = applyStoryboardEdit(working.storyboard, op.edit, working, () =>
          formatTimelineId(randomBytes(12), 12));
      } catch (err) {
        if (err instanceof StoryboardError) failOp(err.code === "invalid" ? "invalid_op" : err.code === "stale" ? "violation" : "not_found", err.message);
        throw err;
      }
      return;
    }
    default:
      applyClipOp(session, working, usedIds, allocId, op, created, changed, pendingBlobs, meta);
  }
}

export function prepareTimelineBatch(
  session: ProjectSession,
  rawOps: readonly unknown[],
):
  | { ok: true; timeline: Timeline; created: string[]; changed: string[]; durationF: number; warnings: string[]; pendingBlobs: Map<string, string> }
  | { ok: false; error: TimelineEditError } {
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return { ok: false, error: { code: "invalid_op", op_index: 0, message: "At least one operation is required." } };
  }
  if (rawOps.length > MAX_TIMELINE_BATCH_OPS) {
    return {
      ok: false,
      error: { code: "limit", op_index: MAX_TIMELINE_BATCH_OPS, message: `At most ${MAX_TIMELINE_BATCH_OPS} operations per batch.` },
    };
  }
  const working = structuredClone(readTimeline(session.project.doc));
  const wasEmpty = working.tracks.length === 0 && working.clips.length === 0;
  const usedIds = new Set<string>([
    ...working.tracks.map((t) => t.id),
    ...working.clips.map((c) => c.id),
  ]);
  const blobBytes = mediaByteSizes(session.project);
  const pendingBlobs = new Map<string, string>();
  const created: string[] = [];
  const changed = new Set<string>();
  const lastOpById = new Map<string, number>();
  const meta: ClipOpBatchMeta = { touchedTracks: new Set(), explicitTransitions: new Set() };
  for (let i = 0; i < rawOps.length; i++) {
    const raw = rawOps[i];
    if (!raw || typeof raw !== "object" || typeof (raw as { op?: unknown }).op !== "string") {
      return { ok: false, error: { code: "invalid_op", op_index: i, message: "Invalid timeline operation object." } };
    }
    const prevCreatedLen = created.length;
    const prevChanged = new Set(changed);
    const op = raw as TimelineOp;
    try {
      if (op.op === "settings" && op.require_empty === true && !wasEmpty) {
        failOp("invalid_op", "Start a new editor to use this template.");
      }
      applySingleOp(session, working, usedIds, op, created, changed, pendingBlobs, meta);
    } catch (err) {
      if (err instanceof OpFailure) {
        return { ok: false, error: { code: err.code, op_index: i, message: err.message } };
      }
      return { ok: false, error: { code: "invalid_op", op_index: i, message: "Timeline operation failed." } };
    }
    const opId = (raw as { id?: unknown }).id;
    if (typeof opId === "string") lastOpById.set(opId, i);
    for (let c = prevCreatedLen; c < created.length; c++) lastOpById.set(created[c]!, i);
    for (const id of changed) if (!prevChanged.has(id)) lastOpById.set(id, i);
  }
  reconcileTrackTransitions(working, meta.touchedTracks, meta.explicitTransitions, changed);
  for (const [hash, html] of pendingBlobs) {
    blobBytes.set(hash, Buffer.byteLength(html, "utf8"));
  }
  const violations = validate(working, { blobBytes });
  if (violations.length > 0) {
    const first = violations[0]!;
    const opIndex = (first.id !== undefined ? lastOpById.get(first.id) : undefined) ?? rawOps.length - 1;
    return {
      ok: false,
      error: { code: violationToEditErrorCode(first.code), op_index: opIndex, message: first.message },
    };
  }
  const createdSet = new Set(created);
  return {
    ok: true,
    timeline: working,
    created,
    changed: [...changed].filter((id) => !createdSet.has(id)),
    durationF: timelineDurationFrames(working.clips),
    warnings: [],
    pendingBlobs,
  };
}
