import { readTimeline } from "@exec-studio/project";
import { computeVisibleBeatRanges, type MotionClip } from "exec-video/model";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { loadMotionSourceFragment } from "./motion-capture";
import { motionGroupKey, motionVersion } from "./motion-version";

const MAX_MOTION_READ_HTML_BYTES = 131_072;

/** Bounded motion source for one clip, with the version token a later replacement must present. */
export async function readMotionSourceOp(session: ProjectSession, args: { clipId: string }) {
  const timeline = readTimeline(session.project.doc);
  const clip = timeline.clips.find((c) => c.id === args.clipId);
  if (!clip) throw new HostError("not_found", `Clip "${args.clipId}" was not found.`);
  if (clip.type !== "motion") {
    throw new HostError("invalid_arguments", `Clip "${args.clipId}" is not a motion clip.`);
  }
  const loaded = await loadMotionSourceFragment(session, clip, timeline.settings.fps, "not_found");
  const html = loaded.sanitizedHtml ?? "";
  const bytes = Buffer.byteLength(html, "utf8");
  const truncated = bytes > MAX_MOTION_READ_HTML_BYTES;
  const groupKey = motionGroupKey(clip);
  const sharedClipIds = timeline.clips
    .filter((c): c is MotionClip => c.type === "motion" && c.source.hash === clip.source.hash && groupKey !== undefined && motionGroupKey(c) === groupKey)
    .map((c) => c.id)
    .sort();
  const beats = clip.beats?.length ? computeVisibleBeatRanges(clip, timeline.settings.fps) : undefined;
  return {
    motion: {
      clip: clip.id,
      name: clip.name,
      version: motionVersion(clip),
      revision: clip.revision,
      scene_revision: clip.scene?.revision,
      block_id: clip.blockId,
      start_f: clip.start,
      dur_f: clip.dur,
      in_ms: clip.inMs ?? 0,
      ...(clip.sourceDurationMs !== undefined ? { source_duration_ms: clip.sourceDurationMs } : {}),
      ...(clip.sourcePath ? { source_path: clip.sourcePath } : {}),
      ...(clip.sourceGroupId ? { source_group_id: clip.sourceGroupId } : {}),
      ...(sharedClipIds.length > 1 ? { shared_clip_ids: sharedClipIds } : {}),
      ...(beats ? { beats } : {}),
      source_hash: clip.source.hash,
      html: truncated ? Buffer.from(html, "utf8").subarray(0, MAX_MOTION_READ_HTML_BYTES).toString("utf8") : html,
      ...(truncated ? { truncated: true, bytes } : {}),
      params: loaded.params,
      param_defs: clip.paramDefs,
      layers: clip.scene?.layers.map((l) => ({ id: l.id, kind: l.kind })),
      findings: loaded.staticFindings.slice(0, 20),
    },
  };
}
