import { readTimeline } from "@exec-studio/project";
import { timelineDurationFrames, validate, type MotionClip, type Timeline } from "exec-video/model";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { findMotionClip, motionVersion, staleMotionResult } from "./motion-version";

/**
 * Other edits may have landed during the awaits of a write. Re-read the live timeline, re-check the target
 * (version, track, lock), and apply only the written clip so concurrent changes to other clips survive.
 */
export function rebaseMotionWrite(
  session: ProjectSession,
  input: {
    working: Timeline;
    targetClip: MotionClip | undefined;
    baseVersion: string | undefined;
    writtenClip: MotionClip;
    /** The fields this write owns. Everything else on the live clip, such as a rename, is kept. */
    written: ReadonlySet<keyof MotionClip>;
    blobBytes: Map<string, number>;
  },
): { timeline: Timeline } | ReturnType<typeof staleMotionResult> {
  const { working, targetClip, baseVersion, writtenClip, written, blobBytes } = input;
  const fresh = structuredClone(readTimeline(session.project.doc));
  if (targetClip) {
    const current = findMotionClip(fresh, targetClip.id);
    if (!current) throw new HostError("conflict", `Clip "${targetClip.id}" was removed while writing.`);
    if (motionVersion(current) !== baseVersion) return staleMotionResult(current, timelineDurationFrames(fresh.clips));
    const liveTrack = fresh.tracks.find((t) => t.id === current.track);
    if (!liveTrack) throw new HostError("conflict", `Track "${current.track}" was removed while writing.`);
    if (liveTrack.locked) throw new HostError("invalid_arguments", `Track "${liveTrack.id}" is locked.`);
    const merged: Record<string, unknown> = { ...current };
    for (const key of written) {
      if (writtenClip[key] === undefined) delete merged[key];
      else merged[key] = writtenClip[key];
    }
    fresh.clips[fresh.clips.indexOf(current)] = merged as unknown as MotionClip;
  } else {
    const known = new Set(fresh.tracks.map((t) => t.id));
    fresh.tracks.push(...working.tracks.filter((t) => !known.has(t.id)));
    fresh.clips.push(writtenClip);
  }
  const violations = validate(fresh, { blobBytes });
  if (violations.length > 0) throw new HostError("conflict", violations[0]!.message);
  return { timeline: fresh };
}
