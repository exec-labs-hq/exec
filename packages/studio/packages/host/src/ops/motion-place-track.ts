import type { Timeline, Track } from "exec-video/model";
import { timelineDurationFrames } from "exec-video/model";
import { HostError } from "../errors";

const MAX_TIMELINE_TRACKS = 32;
const MAX_OVERLAY_TRACKS = 4;

export interface MotionPlaceSpec {
  track?: string | undefined;
  start: number | "end";
  dur: number;
}

export function resolveMotionPlaceTrack(
  working: Timeline,
  usedIds: Set<string>,
  place: MotionPlaceSpec,
  allocId: (used: Set<string>) => string,
): { targetTrack: Track; startF: number; durF: number } {
  let targetTrack: Track;

  if (place.track !== undefined) {
    const explicitTrack = working.tracks.find((t) => t.id === place.track);
    if (!explicitTrack) throw new HostError("not_found", `Track "${place.track}" was not found.`);
    if (explicitTrack.locked) throw new HostError("invalid_arguments", `Track "${explicitTrack.id}" is locked.`);
    if (explicitTrack.kind !== "motion") {
      throw new HostError("invalid_arguments", `Track "${explicitTrack.id}" is a ${explicitTrack.kind} track, not motion.`);
    }
    targetTrack = explicitTrack;
  } else {
    const anyMotion = [...working.tracks]
      .filter((t) => t.kind === "motion")
      .sort((a, b) => a.order - b.order);
    const unlocked = anyMotion.filter((t) => !t.locked);
    if (anyMotion.length > 0 && unlocked.length === 0) {
      throw new HostError("invalid_arguments", "All motion tracks are locked.");
    }

    const createMotionTrack = (): Track => {
      const track: Track = {
        id: allocId(usedIds),
        kind: "motion",
        name: anyMotion.length === 0 ? "Motion" : `Motion ${anyMotion.length + 1}`,
        order: working.tracks.length,
        muted: false,
        locked: false,
        gainDb: 0,
      };
      working.tracks.push(track);
      return track;
    };

    if (place.start === "end") {
      targetTrack = unlocked[0] ?? createMotionTrack();
    } else {
      const startNum = place.start;
      const endF = startNum + place.dur;
      const nonOverlapping = unlocked.find(
        (t) => !working.clips.some((c) => c.track === t.id && c.start < endF && startNum < c.start + c.dur),
      );
      if (nonOverlapping) {
        targetTrack = nonOverlapping;
      } else {
        const overlayCount = working.tracks.filter((t) => t.kind === "video" || t.kind === "motion").length;
        if (overlayCount < MAX_OVERLAY_TRACKS && working.tracks.length < MAX_TIMELINE_TRACKS) {
          targetTrack = createMotionTrack();
        } else {
          targetTrack = unlocked[0] ?? createMotionTrack();
        }
      }
    }
  }

  const trackClips = working.clips.filter((c) => c.track === targetTrack.id);
  const startF = place.start === "end" ? timelineDurationFrames(trackClips) : place.start;
  return { targetTrack, startF, durF: place.dur };
}
