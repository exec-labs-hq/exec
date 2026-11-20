import { computeImageHash } from "@exec-studio/scene-graph";
import {
  applyTimelineState,
  hasTimeline,
  readTimeline,
  timelineReferencedSources,
} from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { createOrigin, transact, type ProjectDoc } from "@exec-studio/sync";
import { msToFrames } from "exec-video/model";
import type { DuplicateStage } from "../duplicate-stage";
import { HostError } from "../errors";
import { MAX_MEDIA_FILE_BYTES } from "../media-limits";
import type { ProjectSession } from "../session";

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
