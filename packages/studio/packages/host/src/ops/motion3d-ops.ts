import { randomBytes } from "node:crypto";
import { readTimeline } from "@exec-studio/project";
import { readText, writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import { MAX_TRACKS, SCENE_IMAGE_EXTENSIONS, validate, type MediaClip, type MotionClip, type SourceRef, type Timeline, type Track } from "exec-video/model";
import {
  applyScene3DPatch, canonicalizeScene3D, GLB_EXT, MAX_GLB_BYTES, MAX_SCENE3D_WIRE_BYTES,
  MOTION3D_EXT, scene3dAssetKeys, scene3dCuesToBeats, validateScene3D, type Scene3D, type Scene3DPatchOp,
} from "exec-video/scene3d";
import * as v from "valibot";
import { MOTION3D_UNDO_RETAIN, planMotion3DSweep, removeMotion3DBlobs, trackMotion3DBlob } from "./motion3d-blob-sweep";
import { HostError } from "../errors";
import { actor as actorSchema, finite, hash, id } from "../schema";
import type { ProjectSession } from "../session";
import { validateMotionParams } from "./motion-contract";
import { resolveMotionPlaceTrack } from "./motion-place-track";
import { findMotionClip, motionGroupKey, motionVersion } from "./motion-version";
import { allocMotionId, commitMotion3DTimeline, inferScene3DParamDefs, isSafeAssetKey, readAndValidateGlbAsset, toMotionBeats } from "./motion-write-3d";
import { mediaByteSizes, resolveDirectMediaSource } from "./timeline-validate";

const assetKeySchema = v.pipe(v.string(), v.minLength(1), v.maxLength(64), v.check(isSafeAssetKey));
const patchAssetRefSchema = v.strictObject({ hash, ext: v.picklist(["glb", "png", "jpg", "jpeg", "webp"]), bytes: v.optional(v.pipe(finite, v.integer(), v.minValue(0))) });
const modelRefSchema = v.strictObject({ hash, ext: v.literal("glb"), bytes: v.pipe(finite, v.integer(), v.minValue(20), v.maxValue(MAX_GLB_BYTES)) });

export const motion3dProtocolArgs = {
  "motion3d.patch": v.strictObject({
    projectId: id, clientId: v.optional(id), actor: actorSchema, runId: v.optional(id),
    clipId: v.pipe(v.string(), v.minLength(1), v.maxLength(64)), expectedVersion: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
    sharedScope: v.optional(v.picklist(["single", "all"])), assets: v.optional(v.record(assetKeySchema, patchAssetRefSchema)),
    ops: v.pipe(v.array(v.record(v.string(), v.unknown())), v.minLength(1), v.maxLength(64)),
  }),
  "motion3d.place_preset": v.strictObject({
    projectId: id, clientId: v.optional(id), actor: actorSchema, runId: v.optional(id),
    presetId: v.picklist(["product-orbit", "cards-in-depth", "audio-pulse"]),
    playheadFrame: v.pipe(finite, v.integer(), v.minValue(0), v.maxValue(60 * 60 * 60)),
    scene: v.record(v.string(), v.unknown()), modelRef: v.optional(modelRefSchema),
    name: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  }),
} as const;

const PATCH_OP_KINDS: Readonly<Record<string, true>> = {
  set_camera: true, set_environment: true, set_node: true, set_material: true, set_light: true,
  upsert_keyframe: true, move_keyframe: true, delete_keyframe: true, upsert_cue: true, delete_cue: true, set_audio_binding: true,
};

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function hasForbiddenWireKey(val: unknown): boolean {
  if (Array.isArray(val)) return val.some(hasForbiddenWireKey);
  return isPlainRecord(val) && Object.entries(val).some(([k, child]) => k === "path" || k === "url" || hasForbiddenWireKey(child));
}

function parsePatchOps(rawOps: readonly Record<string, unknown>[]): Scene3DPatchOp[] {
  if (Buffer.byteLength(JSON.stringify(rawOps), "utf8") > MAX_SCENE3D_WIRE_BYTES || hasForbiddenWireKey(rawOps)) {
    throw new HostError("invalid_arguments", "3D scene patch operations are invalid.");
  }
  const normalized: Record<string, unknown>[] = [];
  for (const rawOp of rawOps) {
    if (!isPlainRecord(rawOp) || typeof rawOp.op !== "string" || !Object.hasOwn(PATCH_OP_KINDS, rawOp.op)) {
      throw new HostError("invalid_arguments", "Unsupported 3D scene patch operation.");
    }
    const op: Record<string, unknown> = { ...rawOp };
    if (op.op === "set_node" && typeof op.nodeId !== "string" && typeof op.id === "string") op.nodeId = op.id;
    if (op.op === "set_material" && typeof op.materialId !== "string" && typeof op.id === "string") op.materialId = op.id;
    if (op.op === "set_light" && typeof op.lightId !== "string" && typeof op.id === "string") op.lightId = op.id;
    if (op.op === "set_audio_binding" && op.binding === undefined && "patch" in op) op.binding = op.patch;
    if ((op.op === "set_camera" || op.op === "set_environment" || op.op === "set_node" || op.op === "set_material" || op.op === "set_light") && !isPlainRecord(op.patch)) {
      throw new HostError("invalid_arguments", `Patch "${op.op}" requires a patch object.`);
    }
    if ((op.op === "set_node" && typeof op.nodeId !== "string") || (op.op === "set_material" && typeof op.materialId !== "string") || (op.op === "set_light" && typeof op.lightId !== "string")) {
      throw new HostError("invalid_arguments", `Patch "${op.op}" requires a target id.`);
    }
    if (op.op === "set_audio_binding" && op.binding !== null && !isPlainRecord(op.binding)) {
      throw new HostError("invalid_arguments", "Patch set_audio_binding requires null or a binding object.");
    }
    normalized.push(op);
  }
  return normalized as unknown as Scene3DPatchOp[];
}

export function findFirstAudioClip(timeline: Timeline): MediaClip | undefined {
  const sortedTracks = [...timeline.tracks].sort((a, b) => a.order - b.order);
  const musicIds = new Set(sortedTracks.filter((t) => t.kind === "music").map((t) => t.id));
  const audioIds = new Set(sortedTracks.filter((t) => t.kind === "music" || t.kind === "voice" || t.kind === "sfx").map((t) => t.id));
  const audioClips = timeline.clips.filter((c): c is MediaClip => c.type === "media" && c.mediaKind === "audio" && c.src !== null).sort((a, b) => a.start - b.start);
  return audioClips.find((c) => musicIds.has(c.track)) ?? audioClips.find((c) => audioIds.has(c.track)) ?? audioClips[0];
}

export async function patchMotion3DOp(session: ProjectSession, rawArgs: Record<string, unknown>) {
  const args = rawArgs as v.InferOutput<(typeof motion3dProtocolArgs)["motion3d.patch"]>;
  const ops = parsePatchOps(args.ops);
  const initial = readTimeline(session.project.doc);
  const clip = findMotionClip(initial, args.clipId);
  if (!clip) throw new HostError("not_found", `Clip "${args.clipId}" was not found.`);
  if (clip.source.ext !== MOTION3D_EXT) throw new HostError("invalid_arguments", `Clip "${args.clipId}" is not a 3D motion clip.`);
  const track = initial.tracks.find((t) => t.id === clip.track);
  if (!track) throw new HostError("not_found", `Track "${clip.track}" was not found.`);
  if (track.locked) throw new HostError("invalid_arguments", `Track "${track.id}" is locked.`);
  if (args.expectedVersion !== motionVersion(clip)) throw new HostError("conflict", "The 3D scene changed. Try again.");

  const rawJson = await readText(session.dir, `media/${clip.source.hash.slice(0, 2)}/${clip.source.hash}.motion3d`, MAX_SCENE3D_WIRE_BYTES, true).catch(() => undefined);
  if (rawJson === undefined) throw new HostError("not_found", `Motion 3D source "${clip.source.hash}" was not found.`);
  let currentParsed: unknown;
  try { currentParsed = JSON.parse(rawJson); } catch { throw new HostError("corrupt_media", "The 3D scene source is unreadable."); }
  const currentValidated = validateScene3D(currentParsed);
  if (!currentValidated.ok) throw new HostError("corrupt_media", "The 3D scene source is invalid.");

  const nextAssets: Record<string, SourceRef> = structuredClone(clip.assets);
  for (const [key, ref] of Object.entries(args.assets ?? {})) {
    if (ref.ext === GLB_EXT) {
      const glb = await readAndValidateGlbAsset(session, ref.hash);
      if (!glb.ok) throw new HostError("invalid_arguments", `Model asset "${key}": ${glb.message}`);
      nextAssets[key] = glb.ref;
    } else {
      const resolved = resolveDirectMediaSource(session, { hash: ref.hash, ext: ref.ext });
      if (!resolved.ok || resolved.value.mediaKind !== "image" || !SCENE_IMAGE_EXTENSIONS.has(resolved.value.src.ext)) {
        throw new HostError("invalid_arguments", `Texture asset "${key}" is not a registered project image.`);
      }
      nextAssets[key] = resolved.value.src;
    }
  }

  const validated = validateScene3D(applyScene3DPatch(currentValidated.scene, ops));
  if (!validated.ok) throw new HostError("invalid_arguments", `${validated.errors[0]!.path}: ${validated.errors[0]!.message}`);
  const { models, textures } = scene3dAssetKeys(validated.scene, clip.params);
  for (const key of models) if (nextAssets[key]?.ext !== GLB_EXT) throw new HostError("invalid_arguments", `Model asset "${key}" is missing.`);
  for (const key of textures) if (!nextAssets[key] || !SCENE_IMAGE_EXTENSIONS.has(nextAssets[key]!.ext)) throw new HostError("invalid_arguments", `Texture asset "${key}" is missing.`);

  const canonicalText = canonicalizeScene3D(validated.scene), utf8Bytes = Buffer.from(canonicalText, "utf8");
  const sourceHash = computeImageHash(utf8Bytes), sourceRef: SourceRef = { hash: sourceHash, ext: MOTION3D_EXT, bytes: utf8Bytes.length };
  const beats = toMotionBeats(scene3dCuesToBeats(validated.scene));

  session.assertLive();
  if (await writeOnce(session.dir, `media/${sourceHash.slice(0, 2)}/${sourceHash}.motion3d`, canonicalText)) trackMotion3DBlob(session, sourceHash);
  session.assertLive();

  const fresh = structuredClone(readTimeline(session.project.doc));
  const liveClip = findMotionClip(fresh, args.clipId);
  if (!liveClip || args.expectedVersion !== motionVersion(liveClip)) throw new HostError("conflict", "The 3D scene changed. Try again.");
  const liveTrack = fresh.tracks.find((t) => t.id === liveClip.track);
  if (!liveTrack || liveTrack.locked) throw new HostError("invalid_arguments", "Track is locked or missing.");

  const originalHash = liveClip.source.hash, groupKey = motionGroupKey(liveClip), newGroupId = `sg${randomBytes(9).toString("base64url")}`;
  const lockedTracks = new Set(fresh.tracks.filter((t) => t.locked).map((t) => t.id));
  const applyToClip = (target: MotionClip, extraAssets?: Record<string, SourceRef>) => {
    target.source = structuredClone(sourceRef); target.revision += 1;
    target.assets = extraAssets ? { ...target.assets, ...extraAssets } : structuredClone(nextAssets);
    target.sourceDurationMs = validated.scene.durationMs;
    if (!validated.scene.environment?.background && target.scope === "full") target.scope = "overlay";
    if (beats.length > 0) target.beats = structuredClone(beats); else delete target.beats;
    if ((target.inMs ?? 0) >= validated.scene.durationMs) target.inMs = 0;
  };

  applyToClip(liveClip);
  const affectedClips = [liveClip.id];
  if (args.sharedScope === "all" && groupKey !== undefined) {
    const peers = fresh.clips.filter((c): c is MotionClip =>
      c.type === "motion" && c.id !== liveClip.id && c.source.hash === originalHash && motionGroupKey(c) === groupKey && !lockedTracks.has(c.track));
    if (sourceHash !== originalHash) { delete liveClip.sourcePath; liveClip.sourceGroupId = newGroupId; }
    for (const peer of peers) {
      applyToClip(peer, nextAssets);
      if (sourceHash !== originalHash) { delete peer.sourcePath; peer.sourceGroupId = newGroupId; }
      affectedClips.push(peer.id);
    }
  } else if (sourceHash !== originalHash) {
    delete liveClip.sourcePath; delete liveClip.sourceGroupId;
  }

  const blobBytes = mediaByteSizes(session.project);
  for (const a of Object.values(nextAssets)) if (typeof a.bytes === "number") blobBytes.set(a.hash, a.bytes);
  blobBytes.set(sourceHash, utf8Bytes.length);
  const violations = validate(fresh, { blobBytes });
  if (violations.length > 0) throw new HostError("invalid_arguments", violations[0]!.message);

  commitMotion3DTimeline(session, { actor: args.actor, clientId: args.clientId, runId: args.runId, label: "Edit 3D scene" }, fresh);
  await removeMotion3DBlobs(session.dir, planMotion3DSweep(session, MOTION3D_UNDO_RETAIN));
  const committed = findMotionClip(readTimeline(session.project.doc), liveClip.id) ?? liveClip;
  return { clip: committed.id, version: motionVersion(committed), sourceHash, revision: committed.revision, affectedClips };
}

export async function placeMotion3DPresetOp(session: ProjectSession, rawArgs: Record<string, unknown>) {
  const args = rawArgs as v.InferOutput<(typeof motion3dProtocolArgs)["motion3d.place_preset"]>;
  if (Buffer.byteLength(JSON.stringify(args.scene), "utf8") > MAX_SCENE3D_WIRE_BYTES || hasForbiddenWireKey(args.scene) || !isPlainRecord(args.scene)) {
    throw new HostError("invalid_arguments", "3D preset scene is invalid.");
  }

  const snapshot = readTimeline(session.project.doc);
  let candidateScene: Record<string, unknown> = args.scene;
  if (args.presetId === "audio-pulse" && isPlainRecord(args.scene.audioBinding)) {
    const rawClipId = typeof args.scene.audioBinding.clipId === "string" ? args.scene.audioBinding.clipId.trim() : "";
    const existingMatch = rawClipId && rawClipId !== "unbound-audio" && rawClipId !== "placeholder"
      ? snapshot.clips.find((c): c is MediaClip => c.id === rawClipId && c.type === "media" && c.mediaKind === "audio" && c.src !== null)
      : undefined;
    const linkedAudio = existingMatch ?? findFirstAudioClip(snapshot);
    candidateScene = { ...args.scene, audioBinding: linkedAudio ? { ...args.scene.audioBinding, clipId: linkedAudio.id } : null };
  }

  const validated = validateScene3D(candidateScene);
  if (!validated.ok) throw new HostError("invalid_arguments", `${validated.errors[0]!.path}: ${validated.errors[0]!.message}`);
  const scene: Scene3D = validated.scene, assets: Record<string, SourceRef> = {};
  if (args.modelRef) {
    const glb = await readAndValidateGlbAsset(session, args.modelRef.hash);
    if (!glb.ok) throw new HostError("invalid_arguments", `Preset model: ${glb.message}`);
    assets.device = glb.ref;
  }
  for (const key of scene3dAssetKeys(scene).models) {
    if (!assets[key] && assets.device) assets[key] = assets.device;
    if (assets[key]?.ext !== GLB_EXT) throw new HostError("invalid_arguments", `Preset model asset "${key}" is missing.`);
  }

  const canonicalText = canonicalizeScene3D(scene), utf8Bytes = Buffer.from(canonicalText, "utf8"), sourceHash = computeImageHash(utf8Bytes);
  session.assertLive();
  await writeOnce(session.dir, `media/${sourceHash.slice(0, 2)}/${sourceHash}.motion3d`, canonicalText);
  session.assertLive();

  const fresh = structuredClone(readTimeline(session.project.doc));
  const durF = Math.max(1, Math.round((scene.durationMs / 1000) * fresh.settings.fps));
  const usedIds = new Set<string>([...fresh.tracks.map((t) => t.id), ...fresh.clips.map((c) => c.id)]);
  const placed = resolveMotionPlaceTrack(fresh, usedIds, { start: args.playheadFrame, dur: durF }, (u) => allocMotionId(u));
  let targetTrack: Track = placed.targetTrack;
  const startF = placed.startF;
  if (fresh.clips.some((c) => c.track === targetTrack.id && c.start < startF + durF && startF < c.start + c.dur) && fresh.tracks.length < MAX_TRACKS) {
    const motionCount = fresh.tracks.filter((t) => t.kind === "motion").length;
    targetTrack = { id: allocMotionId(usedIds), kind: "motion", name: `Motion ${motionCount + 1}`, order: fresh.tracks.length, muted: false, locked: false, gainDb: 0 };
    fresh.tracks.push(targetTrack);
  }

  const paramDefs = inferScene3DParamDefs(scene), paramCheck = validateMotionParams(paramDefs, {}), beats = toMotionBeats(scene3dCuesToBeats(scene));
  const newClip: MotionClip = {
    id: allocMotionId(usedIds), type: "motion", track: targetTrack.id, start: startF, dur: durF, name: args.name,
    blockId: null, source: { hash: sourceHash, ext: MOTION3D_EXT, bytes: utf8Bytes.length }, revision: 1,
    params: paramCheck.params, paramDefs, assets, scope: scene.environment?.background ? "full" : "overlay",
    sourceDurationMs: scene.durationMs, ...(beats.length > 0 ? { beats } : {}),
  };
  fresh.clips.push(newClip);

  const blobBytes = mediaByteSizes(session.project);
  for (const a of Object.values(assets)) if (typeof a.bytes === "number") blobBytes.set(a.hash, a.bytes);
  blobBytes.set(sourceHash, utf8Bytes.length);
  const violations = validate(fresh, { blobBytes });
  if (violations.length > 0) throw new HostError("invalid_arguments", violations[0]!.message);

  commitMotion3DTimeline(session, { actor: args.actor, clientId: args.clientId, runId: args.runId, label: `Add ${args.name}` }, fresh);
  const committed = findMotionClip(readTimeline(session.project.doc), newClip.id) ?? newClip;
  return { clipId: committed.id, version: motionVersion(committed), sourceHash, durationF: committed.dur };
}

export async function dispatchMotion3D(session: ProjectSession, op: string, args: Record<string, unknown>): Promise<unknown> {
  if (op === "motion3d.patch") return patchMotion3DOp(session, args);
  if (op === "motion3d.place_preset") return placeMotion3DPresetOp(session, args);
  throw new HostError("invalid_arguments", "Unknown canvas operation.");
}
