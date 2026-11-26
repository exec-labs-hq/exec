import * as v from "valibot";
import { applyTimelineState, ensureTimelineRoot, readTimeline } from "@exec-studio/project";
import { writeOnce } from "@exec-studio/project/files";
import { createOrigin, transact, type Origin } from "@exec-studio/sync";
import { sceneStatus, timelineDurationFrames, type TimelineEditOutcome } from "exec-video/model";
import { HostError } from "../errors";
import { actor as actorSchema, finite, id } from "../schema";
import type { ProjectSession } from "../session";
import { prepareTimelineBatch } from "./timeline-ops";
import { planTimelineExportOp } from "./timeline-export";
import { planTimelineOp } from "./timeline-plan";
import { verifyTimelineOp } from "./timeline-verify";
import { executeMotionBlocksTool } from "./motion-blocks";
import { compileMotionCaptureOp, compileTimelineLookOp } from "./motion-capture";
import { sceneStillBeginOp, sceneStillCommitOp, sceneStillProtocolArgs } from "./scene-still";
import { bindStoryboardActor } from "./storyboard-actor";
import { readMotionSourceOp } from "./motion-source-read";
import { executeMotionParamsTool } from "./motion-params";
import { executeMotionWriteTool } from "./motion-write";

export {
  copyTimelineBlobsOnDuplicate,
  failPendingTimelineClips,
  settlePendingTimelineClips,
} from "./timeline-pending";

const frameInt = v.pipe(finite, v.integer(), v.minValue(0));
const includeSection = v.picklist(["settings", "tracks", "clips", "storyboard"]);

export const timelineProtocolArgs = {
  ...sceneStillProtocolArgs,
  "timeline.read": v.strictObject({
    projectId: id,
    include: v.optional(v.pipe(v.array(includeSection), v.maxLength(4))),
    fromF: v.optional(frameInt),
    toF: v.optional(frameInt),
    limit: v.optional(v.pipe(finite, v.integer(), v.minValue(1), v.maxValue(2000))),
  }),
  "timeline.edit": v.strictObject({
    projectId: id,
    ops: v.pipe(v.array(v.record(v.string(), v.unknown())), v.maxLength(1024)),
    actor: actorSchema,
    runId: v.optional(id),
    clientId: v.optional(id),
  }),
  "timeline.plan": v.strictObject({ projectId: id }),
  "timeline.verify": v.strictObject({ projectId: id }),
  "timeline.compile_capture": v.strictObject({
    projectId: id,
    clipId: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  }),
  "timeline.compile_look": v.strictObject({ projectId: id }),
  "timeline.export_plan": v.strictObject({
    projectId: id,
    mode: v.optional(v.picklist(["estimate", "start"])),
    callerActor: v.optional(actorSchema),
    size: v.optional(
      v.union([
        v.picklist(["project", "1080p", "4k", "720p"]),
        v.strictObject({
          width: v.pipe(finite, v.integer(), v.minValue(240), v.maxValue(3840)),
          height: v.pipe(finite, v.integer(), v.minValue(240), v.maxValue(3840)),
        }),
      ]),
    ),
    fps: v.optional(v.picklist([24, 25, 30, 60])),
    quality: v.optional(v.picklist(["standard", "draft"])),
  }),
} as const;

const mcpReadSchema = v.strictObject({
  include: v.optional(v.pipe(v.array(includeSection), v.maxLength(4))),
  from_f: v.optional(frameInt),
  to_f: v.optional(frameInt),
  limit: v.optional(v.pipe(finite, v.integer(), v.minValue(1), v.maxValue(400))),
  clip: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
  source: v.optional(v.boolean()),
});

const mcpEditSchema = v.strictObject({
  ops: v.pipe(v.array(v.record(v.string(), v.unknown())), v.minLength(1), v.maxLength(1024)),
});

export function readTimelineOp(
  session: ProjectSession,
  args: {
    include?: Array<"settings" | "tracks" | "clips" | "storyboard">;
    fromF?: number;
    toF?: number;
    limit?: number;
  },
) {
  const timeline = readTimeline(session.project.doc);
  const durationF = timelineDurationFrames(timeline.clips);
  const pending = timeline.clips
    .filter((c) => typeof c.pending === "string" && c.pending.length > 0)
    .map((c) => ({ clip: c.id, generation: c.pending! }));
  const includeSet = new Set(args.include ?? ["settings", "tracks", "clips"]);

  let clips = timeline.clips;
  if (args.fromF !== undefined || args.toF !== undefined) {
    const from = args.fromF ?? 0;
    const to = args.toF ?? Infinity;
    clips = clips.filter((c) =>
      from === to ? c.start <= from && c.start + c.dur > from : c.start + c.dur > from && c.start < to,
    );
  }
  let truncated: true | undefined;
  if (args.limit !== undefined && clips.length > args.limit) {
    clips = clips.slice(0, args.limit);
    truncated = true;
  }
  return {
    ...(includeSet.has("settings") ? { settings: timeline.settings } : {}),
    ...(includeSet.has("tracks") ? { tracks: timeline.tracks } : {}),
    ...(includeSet.has("clips") ? { clips } : {}),
    ...(includeSet.has("storyboard")
      ? { storyboard: (timeline.storyboard?.scenes ?? []).map((scene) => ({ ...scene, status: sceneStatus(scene, timeline) })) }
      : {}),
    durationF,
    pending,
    ...(truncated ? { truncated: true } : {}),
  };
}

export async function editTimelineOp(
  session: ProjectSession,
  args: {
    ops: readonly unknown[];
    actor: string;
    runId?: string;
    clientId?: string;
  },
): Promise<TimelineEditOutcome> {
  let origin: Origin;
  if (args.actor.startsWith("person:")) {
    if (!args.clientId || args.runId) {
      throw new HostError("invalid_arguments", "Timeline actor is invalid.");
    }
    const person = session.person(args.clientId, args.actor);
    origin = createOrigin({ actor: person.actor, clientId: person.clientId, label: "Edit timeline" });
  } else if (args.actor.startsWith("agent:")) {
    if (args.clientId) {
      throw new HostError("invalid_arguments", "Timeline actor is invalid.");
    }
    if (args.runId) {
      const run = session.runs.get(args.runId);
      if (!run || run.actor !== args.actor || run.phase !== "running") {
        throw new HostError("busy", "This canvas run is not active.");
      }
    }
    origin = createOrigin({ actor: args.actor, runId: args.runId, label: "Edit timeline" });
  } else {
    throw new HostError("invalid_arguments", "Timeline actor is invalid.");
  }

  const prepared = prepareTimelineBatch(session, bindStoryboardActor(args.ops, args.actor));
  if (!prepared.ok) return { error: prepared.error };

  if (prepared.pendingBlobs.size > 0) {
    session.assertLive();
    for (const [hash, html] of prepared.pendingBlobs) {
      await writeOnce(session.dir, `media/${hash.slice(0, 2)}/${hash}.html`, html);
    }
    session.assertLive();
  }

  ensureTimelineRoot(session.project.doc);
  const commit = () =>
    transact(session.project, origin, () => {
      applyTimelineState(session.project.doc, prepared.timeline);
    });

  if (args.clientId) {
    session.personHistory.boundary(args.clientId, commit);
  } else {
    const manager = session.history.forActor(args.actor, { runId: args.runId });
    manager.stopCapturing();
    try {
      commit();
    } finally {
      manager.stopCapturing();
    }
  }
  return {
    applied: args.ops.length,
    created: prepared.created,
    changed: prepared.changed,
    durationF: prepared.durationF,
    warnings: prepared.warnings,
  };
}

export function isTimelineToolName(name: string): boolean {
  return (
    name === "video_timeline_read" ||
    name === "video_timeline_edit" ||
    name === "timeline_verify" ||
    name === "video_motion_write" ||
    name === "video_motion_blocks" ||
    name === "motion_params"
  );
}

export async function executeTimelineTool(
  session: ProjectSession,
  name: string,
  rawArgs: Record<string, unknown>,
  actor: string,
  runId?: string,
  expectDoor?: "read" | "write",
): Promise<unknown> {
  if (name === "video_motion_write") {
    return executeMotionWriteTool(session, rawArgs, actor, runId, expectDoor);
  }
  if (name === "video_motion_blocks") {
    return executeMotionBlocksTool(rawArgs, expectDoor);
  }
  if (name === "motion_params") {
    return executeMotionParamsTool(session, rawArgs, actor, runId, expectDoor);
  }
  const mutates = name === "video_timeline_edit";
  if (expectDoor !== undefined && mutates !== (expectDoor === "write")) {
    throw new HostError(
      "invalid_arguments",
      expectDoor === "write"
        ? "This tool only reads. Use canvas_call."
        : "This tool changes the canvas. Use canvas_apply.",
    );
  }
  if (name === "timeline_verify") {
    if (Object.keys(rawArgs).length > 0) {
      throw new HostError("invalid_arguments", "Canvas tool arguments are invalid. Use canvas_tool_schema to see them.");
    }
    return verifyTimelineOp(session);
  }
  if (name === "video_timeline_read") {
    const parsed = v.safeParse(mcpReadSchema, rawArgs);
    if (!parsed.success) throw new HostError("invalid_arguments", "Canvas tool arguments are invalid.");
    if ((parsed.output.clip !== undefined) !== (parsed.output.source === true)) {
      throw new HostError("invalid_arguments", "Pass clip together with source: true to read a motion clip's source.");
    }
    if (parsed.output.clip !== undefined) return readMotionSourceOp(session, { clipId: parsed.output.clip });
    const res = readTimelineOp(session, {
      include: parsed.output.include,
      fromF: parsed.output.from_f,
      toF: parsed.output.to_f,
      limit: parsed.output.limit ?? 400,
    });
    const { durationF, ...rest } = res;
    return { ...rest, duration_f: durationF };
  }
  const parsed = v.safeParse(mcpEditSchema, rawArgs);
  if (!parsed.success) throw new HostError("invalid_arguments", "Canvas tool arguments are invalid.");
  const outcome = await editTimelineOp(session, { ops: parsed.output.ops, actor, runId });
  if ("error" in outcome) return outcome;
  const { durationF, ...rest } = outcome;
  return { ...rest, duration_f: durationF };
}

export async function dispatchTimeline(
  session: ProjectSession,
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (op === "timeline.read") return readTimelineOp(session, args as Parameters<typeof readTimelineOp>[1]);
  if (op === "timeline.edit") return editTimelineOp(session, args as unknown as Parameters<typeof editTimelineOp>[1]);
  if (op === "timeline.plan") return planTimelineOp(session);
  if (op === "timeline.verify") return verifyTimelineOp(session);
  if (op === "timeline.compile_capture") {
    return compileMotionCaptureOp(session, args as unknown as { clipId: string });
  }
  if (op === "timeline.compile_look") {
    return compileTimelineLookOp(session);
  }
  if (op === "timeline.still_begin") {
    return sceneStillBeginOp(session, args as unknown as Parameters<typeof sceneStillBeginOp>[1]);
  }
  if (op === "timeline.still_commit") {
    return sceneStillCommitOp(session, args as unknown as Parameters<typeof sceneStillCommitOp>[1]);
  }
  if (op === "timeline.export_plan") {
    return planTimelineExportOp(
      session,
      args as unknown as Parameters<typeof planTimelineExportOp>[1],
    );
  }
  throw new HostError("invalid_arguments", "Unknown canvas operation.");
}
