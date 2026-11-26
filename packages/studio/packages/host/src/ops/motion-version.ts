import { computeImageHash } from "@exec-studio/scene-graph";
import type { MotionClip, ParamDef, ParamValue, SourceRef, Timeline } from "exec-video/model";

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
    clip.inMs ?? 0,
    clip.sourceDurationMs,
    clip.sourceGroupId,
    clip.sourcePath,
    clip.beats,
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
  after: { scene?: MotionClip["scene"]; declaredKeys: ReadonlySet<string> },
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

/**
 * Identity of the imported source a clip belongs to, independent of HTML content.
 * A persisted group id wins, then the source path. Clips with neither are never grouped.
 */
export function motionGroupKey(clip: MotionClip): string | undefined {
  if (clip.sourceGroupId) return `g:${clip.sourceGroupId}`;
  if (clip.sourcePath) return `p:${clip.sourcePath}`;
  return undefined;
}

/** Source metadata that describes the replaced composition and must not outlive it. */
export function clearMotionSourceMetadata(clip: MotionClip): void {
  delete clip.sourcePath;
  delete clip.sourceDurationMs;
  delete clip.beats;
  delete clip.sourceGroupId;
}

export function discardMotionResult(discard: MotionDiscard, version: string, findings: unknown[], durationF: number, clips?: string[]) {
  return {
    conflict: {
      code: "would_discard",
      message: "This replacement would drop edited layers or parameters. Keep them in the new source, or pass allow_discard to replace them.",
      layers: discard.layers,
      params: discard.params,
      ...(clips && clips.length > 0 ? { clips } : {}),
      version,
    },
    findings,
    duration_f: durationF,
  };
}

export interface SharedPeerOpts {
  targetClipId: string;
  originalSourceHash: string;
  groupKey: string;
  /** Replaces the group id on every affected clip so the group survives the content change. */
  newGroupId: string;
  allowDiscard: boolean;
  source: MotionClip["source"];
  paramDefs: ParamDef[];
  declaredKeys: ReadonlySet<string>;
  explicitParams: Readonly<Record<string, ParamValue>>;
  baseAssets: Readonly<Record<string, SourceRef>>;
  scene?: MotionClip["scene"];
  blockId?: string;
  resolvePeerAssets: (peerParams: Record<string, ParamValue>) => Record<string, SourceRef>;
  validateParams: (values: Record<string, unknown>) => { ok: boolean; params: Record<string, ParamValue> };
}

export type PeerResult = { updated: string[] } | { conflict: MotionDiscard & { clips: string[] } };

/** Unlocked peers: same source group, same current code. Matches the host's locked-track semantics. */
function findPeers(timeline: Timeline, opts: SharedPeerOpts): MotionClip[] {
  const locked = new Set(timeline.tracks.filter((t) => t.locked).map((t) => t.id));
  return timeline.clips.filter((c): c is MotionClip =>
    c.type === "motion" && c.id !== opts.targetClipId && c.source.hash === opts.originalSourceHash &&
    motionGroupKey(c) === opts.groupKey && !locked.has(c.track));
}

/** Peer values that survive the new definitions; keys that fail validation on their own reset to defaults. */
function peerParamsFor(peer: MotionClip, opts: SharedPeerOpts): { params: Record<string, ParamValue>; invalid: string[] } {
  const merged: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(peer.params)) if (opts.declaredKeys.has(k)) merged[k] = val;
  Object.assign(merged, opts.explicitParams);
  const whole = opts.validateParams(merged);
  if (whole.ok) return { params: whole.params, invalid: [] };
  const invalid = Object.keys(merged).filter((k) => !opts.validateParams({ [k]: merged[k] }).ok);
  const kept = Object.fromEntries(Object.entries(merged).filter(([k]) => !invalid.includes(k)));
  return { params: opts.validateParams(kept).params, invalid };
}

/**
 * Updates unlocked peer motion clips of the same source group, keeping each peer's window and overrides.
 * Every peer is checked first; nothing is changed unless all peers can take the update.
 */
export function propagateSharedMotionPeers(timeline: Timeline, opts: SharedPeerOpts): PeerResult {
  const peers = findPeers(timeline, opts).map((clip) => ({ clip, ...peerParamsFor(clip, opts) }));
  if (!opts.allowDiscard) {
    const conflict = { layers: new Set<string>(), params: new Set<string>(), clips: [] as string[] };
    for (const { clip, invalid } of peers) {
      const discard = motionDiscard(clip, { scene: opts.scene, declaredKeys: opts.declaredKeys });
      if (discard.layers.length + discard.params.length + invalid.length === 0) continue;
      discard.layers.forEach((l) => conflict.layers.add(l));
      [...discard.params, ...invalid].forEach((p) => conflict.params.add(p));
      conflict.clips.push(clip.id);
    }
    if (conflict.clips.length > 0) {
      return { conflict: { layers: [...conflict.layers], params: [...conflict.params], clips: conflict.clips } };
    }
  }
  const updated: string[] = [];
  for (const { clip, params } of peers) {
    if (opts.scene) clip.scene = { ...structuredClone(opts.scene), revision: (clip.scene?.revision ?? 0) + 1 };
    else delete clip.scene;
    clip.source = structuredClone(opts.source);
    clip.revision += 1;
    clip.paramDefs = structuredClone(opts.paramDefs);
    clip.params = params;
    clip.assets = opts.resolvePeerAssets(params);
    if (opts.blockId !== undefined) clip.blockId = opts.blockId;
    if (opts.source.hash !== opts.originalSourceHash) {
      clearMotionSourceMetadata(clip);
      clip.sourceGroupId = opts.newGroupId;
    }
    updated.push(clip.id);
  }
  return { updated };
}
