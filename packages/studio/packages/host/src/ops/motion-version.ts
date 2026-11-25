import { computeImageHash } from "@exec-studio/scene-graph";
import type { MotionClip, Timeline } from "exec-video/model";

/**
 * One opaque token for every piece of clip state a source replacement depends on:
 * code revision and hash, scene layer revision, parameter values and definitions, and assets.
 * Any of these changing independently makes the token change.
 */
export function motionVersion(clip: MotionClip): string {
  const state = JSON.stringify([
    clip.track,
    clip.revision,
    clip.source.hash,
    clip.scene?.revision ?? 0,
    clip.params,
    clip.paramDefs,
    clip.assets,
    clip.start,
    clip.dur,
  ]);
  return `mv1:${computeImageHash(Buffer.from(state, "utf8")).slice(0, 16)}`;
}

export interface MotionDiscard {
  layers: string[];
  params: string[];
}

/** What replacing `before` with `after` would silently drop. */
export function motionDiscard(
  before: MotionClip,
  after: { scene?: MotionClip["scene"]; declaredKeys: Set<string> },
): MotionDiscard {
  const kept = new Set((after.scene?.layers ?? []).map((l) => l.id));
  const layers = (before.scene?.layers ?? []).filter((l) => !kept.has(l.id)).map((l) => l.id);
  const params = Object.entries(before.params)
    .filter(([k, val]) => !after.declaredKeys.has(k) && val !== before.paramDefs.find((d) => d.key === k)?.default)
    .map(([k]) => k);
  return { layers, params };
}

export function findMotionClip(timeline: Timeline, id: string): MotionClip | undefined {
  const c = timeline.clips.find((x) => x.id === id);
  return c?.type === "motion" ? c : undefined;
}

export function staleMotionResult(clip: MotionClip, durationF: number) {
  return {
    conflict: {
      code: "stale_version",
      message: "This clip changed since you read it. Read its source again and reapply your change.",
      version: motionVersion(clip),
    },
    findings: [],
    duration_f: durationF,
  };
}

export function discardMotionResult(discard: MotionDiscard, version: string, findings: unknown[], durationF: number) {
  return {
    conflict: {
      code: "would_discard",
      message: "This replacement would drop edited layers or parameters. Keep them in the new source, or pass allow_discard to replace them.",
      layers: discard.layers,
      params: discard.params,
      version,
    },
    findings,
    duration_f: durationF,
  };
}
