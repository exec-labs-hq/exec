import type { MotionClip, Timeline } from 'exec-video/model';
import { oneLine } from '../../agent/model/prompt.js';

const MAX_MOTION_SCENES = 24;
const MAX_CONTROL_KEYS = 12;

export interface TimelineMotionSceneSummary {
  id: string;
  name: string;
  startF: number;
  durF: number;
  inMs?: number;
  revision: number;
  controls: readonly string[];
  controlsCount?: number;
  sharedWith?: readonly string[];
  beatsCount?: number;
}

/** What the agent needs to know about the timeline before it reads it: settings, shape and what is still coming. */
export interface TimelineContextSummary {
  width: number;
  height: number;
  fps: number;
  durationF: number;
  clips: number;
  pending: number;
  tracks: Readonly<Record<string, number>>;
  motionScenes?: readonly TimelineMotionSceneSummary[];
}

function summarizeMotionScenes(clips: readonly Timeline['clips'][number][]): TimelineMotionSceneSummary[] {
  const motionClips = clips.filter((clip): clip is MotionClip => clip.type === 'motion');
  if (motionClips.length === 0) return [];

  const byHash = new Map<string, string[]>();
  for (const clip of motionClips) {
    const hash = clip.source?.hash;
    if (typeof hash !== 'string' || hash.length === 0) continue;
    const list = byHash.get(hash) ?? [];
    list.push(clip.id);
    byHash.set(hash, list);
  }

  return motionClips.slice(0, MAX_MOTION_SCENES).map((clip) => {
    const rawName = clip.name ?? clip.blockId ?? clip.id;
    const allControls = Array.isArray(clip.paramDefs)
      ? clip.paramDefs.map((def) => oneLine(def.key, 40)).filter(Boolean)
      : [];
    const hash = clip.source?.hash;
    const sharedWith = hash ? (byHash.get(hash) ?? []).filter((id) => id !== clip.id) : [];
    const beatsCount = Array.isArray(clip.beats) ? clip.beats.length : 0;
    return {
      id: clip.id,
      name: oneLine(rawName, 64),
      startF: clip.start,
      durF: clip.dur,
      ...(typeof clip.inMs === 'number' && clip.inMs > 0 ? { inMs: clip.inMs } : {}),
      revision: typeof clip.revision === 'number' ? clip.revision : 1,
      controls: allControls.slice(0, MAX_CONTROL_KEYS),
      ...(allControls.length > MAX_CONTROL_KEYS ? { controlsCount: allControls.length } : {}),
      ...(sharedWith.length > 0 ? { sharedWith } : {}),
      ...(beatsCount > 0 ? { beatsCount } : {}),
    };
  });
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
  const motionScenes = summarizeMotionScenes(timeline.clips);
  return {
    width, height, fps, durationF, clips: timeline.clips.length, pending, tracks,
    ...(motionScenes.length > 0 ? { motionScenes } : {}),
  };
}

function formatMotionScene(scene: TimelineMotionSceneSummary, fps: number): string {
  const startSec = (scene.startF / fps).toFixed(1);
  const endSec = ((scene.startF + scene.durF) / fps).toFixed(1);
  const parts = [`${oneLine(scene.id, 48)} "${oneLine(scene.name, 64)}" ${startSec}-${endSec}s r${scene.revision}`];
  if (scene.inMs !== undefined && scene.inMs > 0) parts.push(`in ${(scene.inMs / 1000).toFixed(2)}s`);
  if (scene.controls.length > 0) {
    const extra = scene.controlsCount && scene.controlsCount > scene.controls.length
      ? ` (+${scene.controlsCount - scene.controls.length})`
      : '';
    parts.push(`controls [${scene.controls.join(', ')}${extra}]`);
  }
  if (scene.sharedWith && scene.sharedWith.length > 0) {
    parts.push(`shared [${scene.sharedWith.join(', ')}]`);
  }
  if (scene.beatsCount !== undefined && scene.beatsCount > 0) {
    parts.push(`${scene.beatsCount} ${scene.beatsCount === 1 ? 'beat' : 'beats'}`);
  }
  return parts.join(' ');
}

export function timelineContextLine(summary: TimelineContextSummary): string {
  const kinds = Object.entries(summary.tracks).map(([kind, count]) => `${count} ${kind}`).join(', ');
  const seconds = (summary.durationF / summary.fps).toFixed(1);
  const base = `Timeline: ${summary.width}x${summary.height}, ${summary.fps} fps, ${seconds} s, tracks ${kinds || 'none'}, ${summary.clips} clips, ${summary.pending} pending. Read it with video_timeline_read and read the exec-video-guide skill before editing it.`;
  if (!summary.motionScenes || summary.motionScenes.length === 0) return base;
  const scenes = summary.motionScenes.map((scene) => formatMotionScene(scene, summary.fps)).join('; ');
  return `${base} Motion scenes: ${scenes}.`;
}
