import { MAX_DURATION_SEC, MAX_MOTION_SOURCE_BYTES, MAX_TOTAL_MOTION_BYTES, MAX_TRACKS, quantizeRangeToFrames, type Fps } from 'exec-video/model';
import type { HyperframesProjectAnalysis, MotionFinding } from 'exec-video/motion';
import { lintMotionFragment, sanitizeMotionHtml } from './motion-contract';

export interface Lane<T> { item: T; startF: number; durF: number }
export interface ImportFragment { html: string; findings: MotionFinding[] }

/** Packs items onto non-overlapping lanes per authored track. Callers must drop collapsed (durF 0) items first. */
export function packLanes<T extends { trackIndex: number }>(
  items: readonly T[],
  bounds: (item: T) => { startF: number; durF: number },
): Array<Array<Lane<T>>> {
  const byTrack = new Map<number, Array<Lane<T>>>();
  for (const item of items) {
    const entry = { item, ...bounds(item) };
    const list = byTrack.get(item.trackIndex);
    if (list) list.push(entry); else byTrack.set(item.trackIndex, [entry]);
  }
  const lanes: Array<Array<Lane<T>>> = [];
  for (const trackIndex of [...byTrack.keys()].sort((a, b) => a - b)) {
    const sorted = byTrack.get(trackIndex)!.sort((a, b) => a.startF - b.startF || a.durF - b.durF);
    const group: Array<{ endF: number; items: Array<Lane<T>> }> = [];
    for (const entry of sorted) {
      let lane = group.find((l) => l.endF <= entry.startF);
      if (!lane) { lane = { endF: 0, items: [] }; group.push(lane); }
      lane.items.push(entry);
      lane.endF = entry.startF + entry.durF;
    }
    lanes.push(...group.map((g) => g.items));
  }
  return lanes;
}

/** Placements that survive frame quantization; collapsed ranges (durF 0) are reported separately. */
export function splitCollapsed<T extends { id: string; startSeconds: number; durationSeconds: number }>(items: readonly T[], fps: Fps) {
  const kept: T[] = [], collapsed: T[] = [];
  for (const item of items) (quantizeRangeToFrames(item.startSeconds, item.durationSeconds, fps).durF < 1 ? collapsed : kept).push(item);
  return { kept, collapsed };
}

/**
 * Sanitizes and lints every distinct generated fragment and checks the packed track budget.
 * Shared by inspect and prepare so the review never offers a plan the writer would refuse.
 */
export function validateImportPlan(analysis: HyperframesProjectAnalysis, fps: Fps):
  | { ok: true; fragments: Map<string, ImportFragment> }
  | { ok: false; reason: 'invalid' | 'unsupported'; message: string; sceneId?: string } {
  if (!analysis.title.trim() || analysis.title.length > 256) {
    return { ok: false, reason: 'invalid', message: 'Use a project title of 1 to 256 characters.' };
  }
  if (analysis.canvas.durationSeconds > MAX_DURATION_SEC) {
    return { ok: false, reason: 'unsupported', message: `Exec supports videos up to ${MAX_DURATION_SEC / 60} minutes long.` };
  }
  const fragments = new Map<string, ImportFragment>();
  const distinctHtml = new Set<string>();
  let totalBytes = 0;
  for (const placement of analysis.placements) {
    const def = analysis.definitions[placement.sourcePath];
    if (!def) return { ok: false, reason: 'invalid', message: `Missing definition for "${placement.sourcePath}".`, sceneId: placement.id };
    const { durF } = quantizeRangeToFrames(placement.startSeconds, placement.durationSeconds, fps);
    if (placement.sourceInSeconds + (durF - 1) / fps >= def.durationSeconds) {
      return { ok: false, reason: 'invalid', message: 'The last frame falls beyond the source scene.', sceneId: placement.id };
    }
    if (fragments.has(placement.sourcePath)) continue;
    const sanitized = sanitizeMotionHtml(def.html);
    const lint = sanitized.ok ? lintMotionFragment(sanitized.html, { paramDefs: def.paramDefs, durationSec: def.durationSeconds, fps }) : [];
    const findings = [...sanitized.findings, ...lint];
    const errors = findings.filter((f) => f.level === 'error');
    if (!sanitized.ok || errors.length > 0) {
      const unsupported = errors.some((f) => f.code === 'exec_size' || f.code === 'exec_webkit_unsupported');
      return { ok: false, reason: unsupported ? 'unsupported' : 'invalid', message: `Exec could not import "${def.title}". ${errors.map((f) => f.message).join(' ')}`, sceneId: placement.id };
    }
    const bytes = Buffer.byteLength(sanitized.html, 'utf8');
    if (bytes > MAX_MOTION_SOURCE_BYTES) {
      return { ok: false, reason: 'unsupported', message: `"${def.title}" is too large to import after conversion.`, sceneId: placement.id };
    }
    if (!distinctHtml.has(sanitized.html)) {
      distinctHtml.add(sanitized.html);
      totalBytes += bytes;
    }
    if (totalBytes > MAX_TOTAL_MOTION_BYTES) {
      return { ok: false, reason: 'unsupported', message: 'This project exceeds the total motion source size limit.' };
    }
    fragments.set(placement.sourcePath, { html: sanitized.html, findings });
  }
  const laneCount = packLanes(analysis.placements, (p) => quantizeRangeToFrames(p.startSeconds, p.durationSeconds, fps)).length
    + packLanes(analysis.soundtracks, (s) => quantizeRangeToFrames(s.startSeconds, s.durationSeconds, fps)).length;
  if (laneCount > MAX_TRACKS) {
    return { ok: false, reason: 'unsupported', message: `This project needs ${laneCount} tracks and Exec supports at most ${MAX_TRACKS}.` };
  }
  return { ok: true, fragments };
}

export const collapsedWarning = (id: string) => ({
  code: 'collapsed_placement', message: `"${id}" is shorter than one frame at this frame rate and was skipped.`, sceneId: id,
});
