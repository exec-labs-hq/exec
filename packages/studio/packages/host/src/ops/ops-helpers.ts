import {
  framesToMs,
  msToFrames,
  type Clip,
  type Fps,
  type MediaClip,
  type Timeline,
} from "exec-video/model";

export function clampMediaClipFades(clip: MediaClip): void {
  const half = Math.floor(clip.dur / 2);
  if (clip.fadeInF > half) clip.fadeInF = half;
  if (clip.fadeOutF > half) clip.fadeOutF = half;
}

export function clampMediaClipToSource(clip: MediaClip, fps: Fps): boolean {
  if (clip.mediaKind === "image" || clip.src?.durationMs === undefined || clip.src.durationMs <= 0) {
    return false;
  }
  if (!Number.isFinite(clip.speed) || clip.speed <= 0) return false;
  let mutated = false;
  if (clip.inMs >= clip.src.durationMs) {
    clip.inMs = 0;
    mutated = true;
  }
  const availF = Math.max(1, msToFrames((clip.src.durationMs - clip.inMs) / clip.speed, fps));
  if (clip.dur > availF) {
    clip.dur = availF;
    clampMediaClipFades(clip);
    mutated = true;
  }
  return mutated;
}

export function applyRippleRemoveShift(
  working: Timeline,
  removed: Clip,
  remainingOnTrack: readonly Clip[],
  changed: Set<string>,
): void {
  const sorted = [...remainingOnTrack].sort((a, b) => a.start - b.start || a.dur - b.dur);
  let prev: Clip | undefined;
  let succ: Clip | undefined;
  for (const item of sorted) {
    if (item.start < removed.start || (item.start === removed.start && item.id < removed.id)) {
      prev = item;
    } else if (!succ) {
      succ = item;
    }
  }
  const removedEnd = removed.start + removed.dur;
  let shift = removed.dur;
  let shiftFrom = removed.start;
  if (!prev && succ && succ.start < removedEnd) {
    shift = Math.max(0, succ.start - removed.start);
    shiftFrom = succ.start;
    if (succ.type === "media" && succ.transition) {
      delete succ.transition;
      changed.add(succ.id);
    }
  } else if (prev) {
    const prevEnd = prev.start + prev.dur;
    if (prevEnd > removed.start) {
      shift = Math.max(0, removedEnd - prevEnd);
    }
  }
  if (shift <= 0) return;
  for (const other of remainingOnTrack) {
    if (other.start >= shiftFrom) {
      other.start = Math.max(0, other.start - shift);
      if (other.start === 0 && other.type === "media" && other.transition) {
        delete other.transition;
      }
      changed.add(other.id);
    }
  }
}

export function reconcileTrackTransitions(
  working: Timeline,
  touchedTracks: ReadonlySet<string>,
  explicitTransitions: ReadonlySet<string>,
  changed: Set<string>,
): void {
  if (touchedTracks.size === 0) return;
  const fps = working.settings.fps;
  for (const trackId of touchedTracks) {
    const track = working.tracks.find((t) => t.id === trackId);
    if (!track) continue;
    const trackClips = working.clips.filter((c) => c.track === trackId);
    if (track.kind !== "video" && track.kind !== "overlay") {
      for (const clip of trackClips) {
        if (clip.type === "media" && clip.transition && !explicitTransitions.has(clip.id)) {
          delete clip.transition;
          changed.add(clip.id);
        }
      }
      continue;
    }
    const sorted = [...trackClips].sort(
      (a, b) => a.start - b.start || a.dur - b.dur || (a.id < b.id ? -1 : 1),
    );
    for (let i = 0; i < sorted.length; i++) {
      const curr = sorted[i]!;
      if (curr.type !== "media" || !curr.transition || explicitTransitions.has(curr.id)) continue;
      const prev = i > 0 ? sorted[i - 1] : undefined;
      if (!prev) {
        delete curr.transition;
        changed.add(curr.id);
        continue;
      }
      const prevEnd = prev.start + prev.dur;
      const overlapF = prevEnd - curr.start;
      const currEnd = curr.start + curr.dur;
      if (overlapF <= 0) {
        delete curr.transition;
        changed.add(curr.id);
        continue;
      }
      if (currEnd <= prevEnd) {
        delete curr.transition;
        changed.add(curr.id);
        if (prev.start < curr.start) {
          prev.dur = curr.start - prev.start;
          if (prev.type === "media") clampMediaClipFades(prev);
          changed.add(prev.id);
        }
        continue;
      }
      const maxTr = Math.min(overlapF, Math.floor(prev.dur / 2), currEnd - prevEnd);
      if (maxTr < 1) {
        curr.start += overlapF;
        curr.dur = currEnd - curr.start;
        curr.inMs += Math.round(framesToMs(overlapF, fps) * curr.speed);
        clampMediaClipFades(curr);
        delete curr.transition;
        changed.add(curr.id);
      } else {
        if (overlapF > maxTr) {
          const delta = overlapF - maxTr;
          curr.start += delta;
          curr.dur = currEnd - curr.start;
          curr.inMs += Math.round(framesToMs(delta, fps) * curr.speed);
          clampMediaClipFades(curr);
        }
        if (curr.transition.frames !== maxTr) curr.transition.frames = maxTr;
        changed.add(curr.id);
      }
    }
  }
}
