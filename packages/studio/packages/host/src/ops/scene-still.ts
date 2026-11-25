import * as Y from "yjs";
import { computeImageHash } from "@exec-studio/scene-graph";
import { applyTimelineState, mediaRelativePath, readTimeline } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { createOrigin, transact } from "@exec-studio/sync";
import { applyStoryboardEdit, sceneStatus, StoryboardError, type Timeline } from "exec-video/model";
import { randomBytes } from "node:crypto";
import { formatTimelineId } from "exec-video/model";
import * as v from "valibot";
import { actor as actorSchema, finite, id } from "../schema";
import { HostError } from "../errors";
import { MAX_MEDIA_FILE_BYTES } from "../media-limits";
import type { ProjectSession } from "../session";
import { mediaKindOf, pruneHostImageCache } from "./media";
import { compileTimelineLookOp } from "./motion-capture";

const frameInt = v.pipe(finite, v.integer(), v.minValue(0));
const revision = v.pipe(v.string(), v.regex(/^(sr2|pr1):[a-f0-9]{16}$/u));

export const sceneStillProtocolArgs = {
  "timeline.still_begin": v.strictObject({
    projectId: id,
    sceneId: id,
    expectedRevision: revision,
    atF: frameInt,
  }),
  "timeline.still_commit": v.strictObject({
    projectId: id,
    clientId: id,
    actor: actorSchema,
    sceneId: id,
    expectedRevision: revision,
    atF: frameInt,
    hash: v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/u)),
    ext: v.pipe(v.string(), v.regex(/^[a-z0-9]{1,8}$/u)),
    mime: v.pipe(v.string(), v.maxLength(64)),
    bytes: v.pipe(finite, v.integer(), v.minValue(1)),
    width: v.pipe(finite, v.integer(), v.minValue(1)),
    height: v.pipe(finite, v.integer(), v.minValue(1)),
    source: v.pipe(v.string(), v.maxLength(32)),
  }),
};

/** What can change a rendered frame: everything except notes, approvals and stills. */
function renderState(timeline: Timeline): string {
  return JSON.stringify([timeline.settings, timeline.tracks, timeline.clips]);
}

function locate(timeline: Timeline, sceneId: string) {
  const scene = timeline.storyboard?.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new HostError("not_found", "That scene no longer exists.");
  return { scene, status: sceneStatus(scene, timeline) };
}

/**
 * Starts a scene still: confirms the scene is at the revision the person is looking at and the frame is inside it,
 * and compiles the page the still is captured from. The page and the revision come from the same timeline state,
 * or the request is reported stale.
 */
export async function sceneStillBeginOp(
  session: ProjectSession,
  args: { sceneId: string; expectedRevision: string; atF: number },
) {
  const before = readTimeline(session.project.doc);
  const { status } = locate(before, args.sceneId);
  if (status.revision !== args.expectedRevision) return { stale: true as const, revision: status.revision };
  const actual = status.actual;
  if (!actual || args.atF < actual.startF || args.atF >= actual.startF + actual.durF) {
    throw new HostError("invalid_arguments", "That frame is not in this scene.");
  }
  const stamp = renderState(before);
  const look = await compileTimelineLookOp(session);
  session.assertLive();
  if (renderState(readTimeline(session.project.doc)) !== stamp) {
    return { stale: true as const, revision: locate(readTimeline(session.project.doc), args.sceneId).status.revision };
  }
  return { stale: false as const, revision: status.revision, atF: args.atF, look };
}

interface CommitArgs {
  clientId: string;
  actor: string;
  sceneId: string;
  expectedRevision: string;
  atF: number;
  hash: string;
  ext: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  source: string;
}

/**
 * Publishes a captured still. The image is verified first. Then, with no await in between, the scene's revision is
 * checked again and, only if it still matches, the media record and the board link are written. A stale request
 * writes neither, so no still is ever visible that does not belong to the scene's current version.
 */
export async function sceneStillCommitOp(session: ProjectSession, args: CommitArgs) {
  const bytes = await readBytes(session.dir, mediaRelativePath(args.hash, args.ext), MAX_MEDIA_FILE_BYTES, true)
    .catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return undefined; throw err; });
  if (!bytes || bytes.length !== args.bytes || computeImageHash(bytes) !== args.hash) {
    throw new HostError("invalid_arguments", "The rendered still does not match its content.");
  }
  session.assertLive();
  const origin = session.person(args.clientId, args.actor);
  const timeline = structuredClone(readTimeline(session.project.doc));
  const { status } = locate(timeline, args.sceneId);
  if (status.revision !== args.expectedRevision) return { stale: true as const, revision: status.revision };
  try {
    timeline.storyboard = applyStoryboardEdit(
      timeline.storyboard,
      { kind: "update", id: args.sceneId, patch: { keyframe: { hash: args.hash, ext: args.ext, atF: args.atF, revision: args.expectedRevision } } },
      timeline,
      () => formatTimelineId(randomBytes(12), 12),
    );
  } catch (err) {
    if (err instanceof StoryboardError) throw new HostError("invalid_arguments", err.message);
    throw err;
  }
  const existing = session.project.media.get(args.hash);
  if (existing && (existing.get("ext") !== args.ext || existing.get("bytes") !== args.bytes || mediaKindOf(existing) !== "image")) {
    throw new HostError("conflict", "Canvas image metadata does not match.");
  }
  if (!existing) {
    const record = { hash: args.hash, kind: "image", ext: args.ext, mime: args.mime, bytes: args.bytes, width: args.width, height: args.height, source: args.source };
    transact(session.project, createOrigin({ actor: "system:media", label: "Register media" }), () =>
      session.project.media.set(args.hash, new Y.Map(Object.entries(record))));
  }
  session.editor.graph.images.set(args.hash, bytes);
  pruneHostImageCache(session, args.hash);
  const originFull = createOrigin({ actor: origin.actor, clientId: origin.clientId, label: "Render scene still" });
  session.personHistory.boundary(args.clientId, () =>
    transact(session.project, originFull, () => applyTimelineState(session.project.doc, timeline)));
  return { stale: false as const, revision: status.revision };
}
