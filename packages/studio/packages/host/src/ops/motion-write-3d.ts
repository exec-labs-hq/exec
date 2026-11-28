import { randomBytes } from "node:crypto";
import { applyTimelineState, ensureTimelineRoot, readTimeline } from "@exec-studio/project";
import { readBytes, writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import { createOrigin, transact, type Origin } from "@exec-studio/sync";
import { formatTimelineId, isValidTimelineId, SCENE_IMAGE_EXTENSIONS, SHA1_HEX_RE, timelineDurationFrames, validate, type MotionBeat, type MotionClip, type ParamDef, type ParamValue, type SourceRef, type Timeline, type Track } from "exec-video/model";
import { canonicalizeScene3D, GLB_EXT, MAX_GLB_BYTES, MOTION3D_EXT, scene3dAssetKeys, scene3dCuesToBeats, validateGlbBytes, validateScene3D, type Scene3D, type Scene3DCueBeat } from "exec-video/scene3d";
import { HostError } from "../errors";
import { trackMotion3DBlob } from "./motion3d-blob-sweep";
import type { ProjectSession } from "../session";
import { rebaseMotionWrite } from "./motion-commit";
import { validateMotionParams, type MotionFinding } from "./motion-contract";
import { resolveMotionImageAssets } from "./motion-uidemo";
import { clearMotionSourceMetadata, discardMotionResult, findMotionClip, motionDiscard, motionGroupKey, motionVersion, propagateSharedMotionPeers, type SharedPeerOpts } from "./motion-version";
import { mediaByteSizes, resolveDirectMediaSource } from "./timeline-validate";
import { findFirstAudioClip } from "./motion3d-ops";

const FORBIDDEN_ASSET_KEYS: Readonly<Record<string, true>> = Object.assign(Object.create(null) as Record<string, true>, { __proto__: true as const, constructor: true as const, prototype: true as const, path: true as const, url: true as const });
export const isSafeAssetKey = (key: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(key) && !FORBIDDEN_ASSET_KEYS[key];
export const toMotionBeats = (cues: readonly Scene3DCueBeat[]): MotionBeat[] => cues.map(({ id, label, startMs, durationMs }) => ({ id, label, startMs, durationMs }));

export function allocMotionId(used: Set<string>, requested?: string): string {
  if (requested !== undefined) {
    if (!isValidTimelineId(requested) || used.has(requested)) throw new HostError("invalid_arguments", `Timeline id "${requested}" is invalid or already in use.`);
    used.add(requested); return requested;
  }
  for (let i = 0; i < 16; i++) {
    const candidate = formatTimelineId(randomBytes(12), 12);
    if (!used.has(candidate)) { used.add(candidate); return candidate; }
  }
  throw new HostError("invalid_arguments", "Could not allocate a unique timeline id.");
}

export function inferScene3DParamDefs(scene: Scene3D, explicitDefs?: readonly ParamDef[]): ParamDef[] {
  if (explicitDefs && explicitDefs.length > 0) return explicitDefs.map((d) => structuredClone(d));
  const out: ParamDef[] = [], seen = new Set<string>();
  const num = (key: string, label: string, def: number, min: number, max: number): ParamDef => ({ key, type: "number", label, default: def, min, max });
  for (const b of scene.paramBindings ?? []) {
    if (seen.has(b.paramKey) || FORBIDDEN_ASSET_KEYS[b.paramKey]) continue;
    const raw = b.paramKey.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
    const label = raw ? `${raw[0]!.toUpperCase()}${raw.slice(1)}` : b.paramKey;
    let def: ParamDef | undefined;
    if (b.targetKind === "camera") {
      if (b.property === "fovDeg") def = num(b.paramKey, label, scene.camera.fovDeg, 5, 140);
      else if (b.property === "orthoHeight") def = num(b.paramKey, label, scene.camera.orthoHeight ?? 10, 0.1, 1000);
      else if (b.property === "rollDeg") def = num(b.paramKey, label, scene.camera.rollDeg ?? 0, -360, 360);
    } else if (b.targetKind === "light") {
      const l = scene.lights.find((x) => x.id === b.targetId);
      if (l && b.property === "intensity") def = num(b.paramKey, label, l.intensity, 0, 20);
      else if (l && b.property === "color") def = { key: b.paramKey, type: "color", label, default: l.color };
    } else if (b.targetKind === "material") {
      const m = scene.materials.find((x) => x.id === b.targetId);
      if (m && b.property === "color") def = { key: b.paramKey, type: "color", label, default: m.color };
      else if (m && (b.property === "opacity" || b.property === "roughness" || b.property === "metalness")) def = num(b.paramKey, label, m[b.property], 0, 1);
      else if (m && b.property === "emissiveIntensity") def = num(b.paramKey, label, m.emissiveIntensity ?? 0, 0, 10);
      else if (m && b.property === "textureAssetKey") def = { key: b.paramKey, type: "image", label, default: m.textureAssetKey ?? "" };
    } else {
      const n = scene.nodes.find((x) => x.id === b.targetId);
      if (n && b.property === "visible") def = { key: b.paramKey, type: "bool", label, default: n.visible ?? true };
      else if (n?.kind === "image-plane" && b.property === "textureAssetKey") def = { key: b.paramKey, type: "image", label, default: n.textureAssetKey };
      else if (n?.kind === "glb" && b.property === "modelAssetKey") def = { key: b.paramKey, type: "text", label, default: n.modelAssetKey };
    }
    if (def) { out.push(def); seen.add(b.paramKey); }
  }
  return out;
}

export async function readAndValidateGlbAsset(
  session: ProjectSession, hash: string,
): Promise<{ ok: true; ref: SourceRef } | { ok: false; code: string; message: string }> {
  if (!SHA1_HEX_RE.test(hash)) return { ok: false, code: "glb_hash", message: `Invalid GLB SHA-1 hash "${hash}".` };
  const bytes = await readBytes(session.dir, `media/${hash.slice(0, 2)}/${hash}.glb`, MAX_GLB_BYTES, true).catch(() => null);
  if (bytes === null) return { ok: false, code: "glb_size", message: `GLB model "${hash}" could not be read or exceeds 32 MiB.` };
  if (bytes === undefined) return { ok: false, code: "glb_not_found", message: `GLB model "${hash}" was not found in project media.` };
  const check = validateGlbBytes(bytes);
  return check.ok ? { ok: true, ref: { hash, ext: GLB_EXT, bytes: bytes.byteLength } } : { ok: false, code: check.code, message: check.message };
}

export function commitMotion3DTimeline(session: ProjectSession, args: { actor: string; runId?: string; clientId?: string; label: string }, nextTimeline: Timeline): void {
  let origin: Origin;
  if (args.actor.startsWith("person:")) {
    if (!args.clientId || args.runId) throw new HostError("invalid_arguments", "Timeline actor is invalid.");
    const person = session.person(args.clientId, args.actor);
    origin = createOrigin({ actor: person.actor, clientId: person.clientId, label: args.label });
  } else if (args.actor.startsWith("agent:")) {
    if (args.clientId) throw new HostError("invalid_arguments", "Timeline actor is invalid.");
    const run = args.runId ? session.runs.get(args.runId) : undefined;
    if (args.runId && (!run || run.actor !== args.actor || run.phase !== "running")) throw new HostError("busy", "This canvas run is not active.");
    origin = createOrigin({ actor: args.actor, runId: args.runId, label: args.label });
  } else throw new HostError("invalid_arguments", "Timeline actor is invalid.");
  if (session.project.meta.get("schema") === 2) throw new HostError("invalid_arguments", "Sketch projects cannot contain 3D scenes.");
  ensureTimelineRoot(session.project.doc);
  const apply = () => transact(session.project, origin, () => { session.project.meta.set("schema", 3); applyTimelineState(session.project.doc, nextTimeline); });
  if (args.clientId) session.personHistory.boundary(args.clientId, apply);
  else { const m = session.history.forActor(args.actor, { runId: args.runId }); m.stopCapturing(); try { apply(); } finally { m.stopCapturing(); } }
}

export interface Motion3DWriteInput {
  scene3d: Record<string, unknown>; assets?: Record<string, string>; params?: Record<string, ParamValue>;
  params_def?: ParamDef[]; place?: { id?: string }; name?: string; scope?: "full" | "overlay";
  allow_discard?: boolean; shared_scope?: "single" | "all";
}

export async function executeMotion3DWrite(
  session: ProjectSession,
  input: Motion3DWriteInput,
  ctx: { working: Timeline; initialDurationF: number; usedIds: Set<string>; targetClip: MotionClip | undefined; targetTrack: Track; startF: number; durF: number; actor: string; runId?: string },
): Promise<unknown> {
  const { working, initialDurationF, usedIds, targetClip, targetTrack, startF, durF, actor, runId } = ctx;
  const rawInputAssets = input.assets ?? {}, assetEntries = Object.entries(rawInputAssets);
  for (const [key] of assetEntries) if (!isSafeAssetKey(key)) throw new HostError("invalid_arguments", `Invalid asset key "${key}".`);
  let rawScene = input.scene3d;
  if (typeof rawScene.audioBinding === "object" && rawScene.audioBinding !== null && !Array.isArray(rawScene.audioBinding)) {
    const ab = rawScene.audioBinding as Record<string, unknown>;
    if (ab.clipId === "unbound-audio" || ab.clipId === "placeholder") {
      const linked = findFirstAudioClip(working);
      rawScene = { ...rawScene, audioBinding: linked ? { ...ab, clipId: linked.id } : null };
    }
  }
  const res = validateScene3D(rawScene);
  if (!res.ok) return { findings: res.errors.map((e) => ({ level: "error" as const, code: e.code, message: `${e.path}: ${e.message}` })), duration_f: initialDurationF };
  const scene = res.scene, paramDefs = inferScene3DParamDefs(scene, input.params_def), declaredKeys = new Set(paramDefs.map((d) => d.key));
  const baseExistingParams: Record<string, unknown> = {};
  if (targetClip) for (const [k, val] of Object.entries(targetClip.params)) if (declaredKeys.has(k)) baseExistingParams[k] = val;
  const paramCheck = validateMotionParams(paramDefs, { ...baseExistingParams, ...(input.params ?? {}) });

  const preserved: Record<string, SourceRef> = {};
  for (const [k, v] of Object.entries(targetClip?.assets ?? {})) {
    if (isSafeAssetKey(k) && (v.ext === GLB_EXT || v.ext === "woff2" || SCENE_IMAGE_EXTENSIONS.has(v.ext))) preserved[k] = structuredClone(v);
  }
  const nextAssets: Record<string, SourceRef> = { ...preserved, ...resolveMotionImageAssets(session, paramDefs, paramCheck.params, preserved, undefined, new Set(Object.keys(preserved))) };
  const assetFindings: MotionFinding[] = [], { models, textures } = scene3dAssetKeys(scene, paramCheck.params), handledKeys = new Set([...models, ...textures]);

  for (const key of models) {
    const hash = rawInputAssets[key] ?? (SHA1_HEX_RE.test(key) ? key : nextAssets[key]?.hash);
    if (!hash) { assetFindings.push({ level: "error", code: "missing_model_asset", message: `Model asset "${key}" is missing.` }); continue; }
    const glb = await readAndValidateGlbAsset(session, hash);
    if (!glb.ok) assetFindings.push({ level: "error", code: glb.code, message: `Model asset "${key}": ${glb.message}` });
    else nextAssets[key] = glb.ref;
  }
  for (const key of textures) {
    const hash = rawInputAssets[key] ?? (SHA1_HEX_RE.test(key) ? key : nextAssets[key]?.hash);
    const resolved = hash ? resolveDirectMediaSource(session, { hash }) : undefined;
    if (!resolved || !resolved.ok || resolved.value.mediaKind !== "image" || !SCENE_IMAGE_EXTENSIONS.has(resolved.value.src.ext)) {
      assetFindings.push({ level: "error", code: "missing_texture_asset", message: `Texture asset "${key}" is not a registered project image.` });
    } else nextAssets[key] = resolved.value.src;
  }
  for (const [key, hash] of assetEntries) {
    if (handledKeys.has(key)) continue;
    const img = resolveDirectMediaSource(session, { hash });
    if (img.ok && img.value.mediaKind === "image" && SCENE_IMAGE_EXTENSIONS.has(img.value.src.ext)) { nextAssets[key] = img.value.src; continue; }
    const glb = await readAndValidateGlbAsset(session, hash);
    if (glb.ok) nextAssets[key] = glb.ref;
    else assetFindings.push({ level: "error", code: "asset_not_found", message: `Asset "${key}" ("${hash}") was not found.` });
  }

  const findings: MotionFinding[] = [...paramCheck.findings, ...assetFindings];
  if (findings.some((f) => f.level === "error")) return { findings, duration_f: initialDurationF };

  const canonicalText = canonicalizeScene3D(scene), utf8Bytes = Buffer.from(canonicalText, "utf8"), sourceHash = computeImageHash(utf8Bytes);
  const sourceRef: SourceRef = { hash: sourceHash, ext: MOTION3D_EXT, bytes: utf8Bytes.length };
  const sourceDurationMs = scene.durationMs, beats = toMotionBeats(scene3dCuesToBeats(scene)), baseVersion = targetClip ? motionVersion(targetClip) : undefined;
  if (targetClip && input.allow_discard !== true) {
    const discard = motionDiscard(targetClip, { scene: undefined, declaredKeys });
    if (discard.layers.length > 0 || discard.params.length > 0) return discardMotionResult(discard, baseVersion!, findings, initialDurationF);
  }

  const originalSourceHash = targetClip?.source.hash, groupKey = targetClip ? motionGroupKey(targetClip) : undefined;
  const newGroupId = `sg${randomBytes(9).toString("base64url")}`;
  const peerOpts: SharedPeerOpts | undefined = targetClip && input.shared_scope === "all" && originalSourceHash && groupKey
    ? {
        targetClipId: targetClip.id, originalSourceHash, groupKey, newGroupId, allowDiscard: input.allow_discard === true,
        source: sourceRef, paramDefs, declaredKeys, explicitParams: (input.params ?? {}) as Record<string, ParamValue>, baseAssets: nextAssets,
        resolvePeerAssets: (pp) => ({ ...nextAssets, ...resolveMotionImageAssets(session, paramDefs, pp, nextAssets, undefined, new Set(Object.keys(nextAssets))) }),
        validateParams: (values) => validateMotionParams(paramDefs, values),
      }
    : undefined;
  const syncPeers3D = (tl: Timeline, ids: readonly string[]) => {
    for (const id of ids) {
      const p = tl.clips.find((c): c is MotionClip => c.id === id && c.type === "motion");
      if (!p) continue;
      p.blockId = null; p.sourceDurationMs = sourceDurationMs;
      if (beats.length > 0) p.beats = structuredClone(beats); else delete p.beats;
      if ((p.inMs ?? 0) >= sourceDurationMs) p.inMs = 0;
    }
  };

  const replacedSource = originalSourceHash !== undefined && originalSourceHash !== sourceHash;
  let resetInMs = false, downgradedScope = false, writtenClip: MotionClip;
  if (targetClip) {
    delete targetClip.scene;
    if (input.scope === undefined && !scene.environment?.background && targetClip.scope === "full") { targetClip.scope = "overlay"; downgradedScope = true; }
    Object.assign(targetClip, {
      blockId: null, source: sourceRef, revision: targetClip.revision + 1, paramDefs, params: paramCheck.params, assets: nextAssets,
      ...(input.name !== undefined ? { name: input.name } : {}), ...(input.scope !== undefined ? { scope: input.scope } : {}),
    });
    if (replacedSource) { clearMotionSourceMetadata(targetClip); if (peerOpts) targetClip.sourceGroupId = newGroupId; }
    targetClip.sourceDurationMs = sourceDurationMs;
    if (beats.length > 0) targetClip.beats = beats; else delete targetClip.beats;
    if ((targetClip.inMs ?? 0) >= sourceDurationMs) { targetClip.inMs = 0; resetInMs = true; }
    if (peerOpts) {
      const pc = propagateSharedMotionPeers(working, peerOpts);
      if ("conflict" in pc) return discardMotionResult(pc.conflict, baseVersion!, findings, initialDurationF, pc.conflict.clips);
      syncPeers3D(working, pc.updated);
    }
    writtenClip = structuredClone(targetClip);
  } else {
    writtenClip = {
      id: allocMotionId(usedIds, input.place!.id), type: "motion", track: targetTrack.id, start: startF, dur: durF,
      ...(input.name !== undefined ? { name: input.name } : {}), blockId: null, source: sourceRef, revision: 1,
      params: paramCheck.params, paramDefs, assets: nextAssets, scope: input.scope ?? (scene.environment?.background ? "full" : "overlay"),
      sourceDurationMs, ...(beats.length > 0 ? { beats } : {}),
    };
    working.clips.push(writtenClip);
  }

  const blobBytes = mediaByteSizes(session.project);
  for (const a of Object.values(nextAssets)) if (typeof a.bytes === "number") blobBytes.set(a.hash, a.bytes);
  blobBytes.set(sourceHash, utf8Bytes.length);
  const violations = validate(working, { blobBytes });
  if (violations.length > 0) throw new HostError("invalid_arguments", violations[0]!.message);

  session.assertLive();
  if (await writeOnce(session.dir, `media/${sourceHash.slice(0, 2)}/${sourceHash}.motion3d`, canonicalText)) trackMotion3DBlob(session, sourceHash);
  session.assertLive();

  const written = new Set<keyof MotionClip>(["source", "revision", "paramDefs", "params", "assets", "scene", "blockId", "sourceDurationMs", "beats"]);
  if (replacedSource) { written.add("sourcePath"); written.add("sourceGroupId"); }
  if (resetInMs) written.add("inMs");
  if (input.name !== undefined) written.add("name");
  if (input.scope !== undefined || downgradedScope) written.add("scope");
  const rebased = rebaseMotionWrite(session, { working, targetClip, baseVersion, writtenClip, written, blobBytes });
  if ("conflict" in rebased) return rebased;
  const fresh = rebased.timeline;
  let affectedPeers: string[] = [];
  if (peerOpts) {
    const pr = propagateSharedMotionPeers(fresh, peerOpts);
    if ("conflict" in pr) {
      const liveTarget = fresh.clips.find((c) => c.id === targetClip!.id) as MotionClip;
      return discardMotionResult(pr.conflict, motionVersion(liveTarget), findings, timelineDurationFrames(fresh.clips), pr.conflict.clips);
    }
    syncPeers3D(fresh, pr.updated);
    affectedPeers = pr.updated;
    if (affectedPeers.length > 0) {
      const fv = validate(fresh, { blobBytes });
      if (fv.length > 0) throw new HostError("conflict", fv[0]!.message);
    }
  }
  commitMotion3DTimeline(session, { actor, runId, label: "Write 3D motion scene" }, fresh);
  const committed = findMotionClip(readTimeline(session.project.doc), writtenClip.id) ?? writtenClip;
  const affectedClips = [committed.id, ...affectedPeers];
  return { clip: committed, version: motionVersion(committed), source_hash: sourceHash, findings, duration_f: timelineDurationFrames(fresh.clips), ...(affectedClips.length > 1 ? { affected_clips: affectedClips } : {}) };
}
