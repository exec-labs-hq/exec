import type { Timeline } from 'exec-video/model';

/** What the agent needs to know about the timeline before it reads it: settings, shape and what is still coming. */
export interface TimelineContextSummary {
  width: number;
  height: number;
  fps: number;
  durationF: number;
  clips: number;
  pending: number;
  tracks: Readonly<Record<string, number>>;
}

/** Null for a canvas with no timeline content, so a plain design canvas adds nothing to the prompt. */
export function summarizeTimeline(timeline: Timeline): TimelineContextSummary | null {
  if (timeline.tracks.length === 0 && timeline.clips.length === 0) return null;
  const tracks: Record<string, number> = {};
  for (const track of timeline.tracks) tracks[track.kind] = (tracks[track.kind] ?? 0) + 1;
  let durationF = 0;
  let pending = 0;
  for (const clip of timeline.clips) {
    durationF = Math.max(durationF, clip.start + clip.dur);
    if ('pending' in clip && typeof clip.pending === 'string' && clip.pending.length > 0) pending += 1;
  }
  const { width, height, fps } = timeline.settings;
  return { width, height, fps, durationF, clips: timeline.clips.length, pending, tracks };
}

export function timelineContextLine(summary: TimelineContextSummary): string {
  const kinds = Object.entries(summary.tracks).map(([kind, count]) => `${count} ${kind}`).join(', ');
  const seconds = (summary.durationF / summary.fps).toFixed(1);
  return `Timeline: ${summary.width}x${summary.height}, ${summary.fps} fps, ${seconds} s, tracks ${kinds || 'none'}, ${summary.clips} clips, ${summary.pending} pending. Read it with canvas_timeline_read and read the exec-video-guide skill before editing it.`;
}
