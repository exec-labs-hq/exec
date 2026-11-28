import { randomBytes } from "node:crypto";
import { readTimeline } from "@exec-studio/project";
import { writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import { framesToSec, timelineDurationFrames, validate, type MotionClip, type ParamDef, type ParamValue, type Track } from "exec-video/model";
import * as v from "valibot";
import { HostError } from "../errors";
import { finite } from "../schema";
import type { ProjectSession } from "../session";
import { commitTimelineOrigin, getMotionBlockMeta, inferParamDefs, instantiateMotionBlock, lintMotionFragment, MAX_MOTION_WIRE_HTML_BYTES, sanitizeMotionHtml, validateMotionParams } from "./motion-contract";
import { collectProjectBrand, prepareUiDemoWrite, resolveMotionImageAssets, type PreparedUiDemo } from "./motion-uidemo";
import { resolveMotionPlaceTrack } from "./motion-place-track";
import { rebaseMotionWrite } from "./motion-commit";
import { clearMotionSourceMetadata, discardMotionResult, motionDiscard, motionGroupKey, motionVersion, propagateSharedMotionPeers, staleMotionResult, type SharedPeerOpts } from "./motion-version";
import { executeMotion3DPatchTool } from "./motion-patch3d-bridge";
import { allocMotionId, executeMotion3DWrite } from "./motion-write-3d";
import { mediaByteSizes } from "./timeline-validate";

const paramScalar = v.union([v.string(), finite, v.boolean()]);
const paramType = v.picklist(["text", "color", "number", "enum", "image", "font", "bool"]);

export const hostParamDefSchema = v.strictObject({
  key: v.pipe(v.string(), v.minLength(1), v.maxLength(64), v.regex(/^[a-zA-Z_][a-zA-Z0-9_-]*$/), v.check((k) => k !== "__proto__" && k !== "constructor" && k !== "prototype", "Reserved parameter key.")),
  type: paramType,
  label: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  default: paramScalar,
  min: v.optional(finite),
  max: v.optional(finite),
  options: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(128))), v.minLength(1), v.maxLength(64))),
});

const placeSchema = v.strictObject({
  id: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
  track: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
  start: v.union([v.pipe(finite, v.integer(), v.minValue(0)), v.literal("end")]),
  dur: v.pipe(finite, v.integer(), v.minValue(1)),
});

const motionWriteSchema = v.strictObject({
  html: v.optional(v.pipe(v.string(), v.minLength(1))),
  from_block: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
  scene3d: v.optional(v.record(v.string(), v.unknown())),
  patch_3d: v.optional(v.pipe(v.array(v.record(v.string(), v.unknown())), v.minLength(1), v.maxLength(64))),
  assets: v.optional(v.record(v.pipe(v.string(), v.minLength(1), v.maxLength(64)), v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/)))),
  params: v.optional(v.record(v.pipe(v.string(), v.minLength(1), v.maxLength(64)), paramScalar)),
  params_def: v.optional(v.pipe(v.array(hostParamDefSchema), v.maxLength(64))),
  clip: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
  place: v.optional(placeSchema),
  name: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(256))),
  scope: v.optional(v.picklist(["full", "overlay"])),
  expected_version: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(80))),
  allow_discard: v.optional(v.boolean()),
  shared_scope: v.optional(v.picklist(["single", "all"])),
});

export async function executeMotionWriteTool(
  session: ProjectSession,
  rawArgs: Record<string, unknown>,
  actor: string,
  runId?: string,
  expectDoor?: "read" | "write",
): Promise<unknown> {
  if (expectDoor === "read") throw new HostError("invalid_arguments", "This tool changes the canvas. Use canvas_apply.");
  const parsed = v.safeParse(motionWriteSchema, rawArgs);
  if (!parsed.success) throw new HostError("invalid_arguments", "Canvas tool arguments are invalid.");
  const input = parsed.output;
  const hasHtml = input.html !== undefined;
  const hasBlock = input.from_block !== undefined;
  const hasScene3d = input.scene3d !== undefined;
  const hasPatch3d = input.patch_3d !== undefined;
  const hasClip = input.clip !== undefined;
  const hasPlace = input.place !== undefined;
  if ((Number(hasHtml) + Number(hasBlock) + Number(hasScene3d) + Number(hasPatch3d)) !== 1) {
    throw new HostError("invalid_arguments", "Pass exactly one of html, from_block, scene3d, or patch_3d.");
  }
  if (hasPatch3d && (!hasClip || hasPlace)) {
    throw new HostError("invalid_arguments", "patch_3d applies only to an existing clip.");
  }
  if (hasClip === hasPlace) {
    throw new HostError("invalid_arguments", "Pass exactly one of clip or place.");
  }
  if (input.assets !== undefined && !hasScene3d && !hasPatch3d) throw new HostError("invalid_arguments", "assets applies only to scene3d or patch_3d writes.");
  if (hasClip && input.expected_version === undefined) {
    throw new HostError("invalid_arguments", "Changing an existing motion clip needs expected_version. Call video_timeline_read with clip and source set to true, then retry with the returned version.");
  }
  if ((input.expected_version !== undefined || input.allow_discard !== undefined || input.shared_scope !== undefined) && !hasClip) {
    throw new HostError("invalid_arguments", "expected_version, allow_discard, and shared_scope apply to an existing clip.");
  }
  if (hasPatch3d) {
    return executeMotion3DPatchTool(session, { clipId: input.clip!, expectedVersion: input.expected_version!, sharedScope: input.shared_scope, rawAssets: input.assets, ops: input.patch_3d!, actor, runId });
  }
  if (input.html !== undefined && Buffer.byteLength(input.html, "utf8") > MAX_MOTION_WIRE_HTML_BYTES) {
    throw new HostError("invalid_arguments", "Motion HTML exceeds the 256 KiB wire limit.");
  }

  const working = structuredClone(readTimeline(session.project.doc));
  const initialDurationF = timelineDurationFrames(working.clips);
  const usedIds = new Set<string>([...working.tracks.map((t) => t.id), ...working.clips.map((c) => c.id)]);

  let targetClip: MotionClip | undefined;
  let targetTrack: Track;
  let startF: number;
  let durF: number;

  if (input.clip !== undefined) {
    const found = working.clips.find((c) => c.id === input.clip);
    if (!found) throw new HostError("not_found", `Clip "${input.clip}" was not found.`);
    if (found.type !== "motion") throw new HostError("invalid_arguments", `Clip "${input.clip}" is not a motion clip.`);
    const track = working.tracks.find((t) => t.id === found.track);
    if (!track) throw new HostError("not_found", `Track "${found.track}" was not found.`);
    if (track.locked) throw new HostError("invalid_arguments", `Track "${track.id}" is locked.`);
    if (input.expected_version !== undefined && input.expected_version !== motionVersion(found)) {
      return staleMotionResult(found, initialDurationF);
    }
    targetClip = found;
    targetTrack = track;
    startF = found.start;
    durF = found.dur;
  } else {
    const placed = resolveMotionPlaceTrack(working, usedIds, input.place!, (used) => allocMotionId(used));
    targetTrack = placed.targetTrack;
    startF = placed.startF;
    durF = placed.durF;
  }
  if (input.scene3d !== undefined) {
    return executeMotion3DWrite(
      session,
      { ...input, scene3d: input.scene3d, params_def: input.params_def as ParamDef[] | undefined, params: input.params as Record<string, ParamValue> | undefined },
      { working, initialDurationF, usedIds, targetClip, targetTrack, startF, durF, actor, runId },
    );
  }

  const durSec = framesToSec(durF, working.settings.fps);
  const brand = collectProjectBrand(session);
  let rawHtml: string;
  let scene: MotionClip['scene'];
  let explicitDefs: ParamDef[] | undefined = input.params_def as ParamDef[] | undefined;
  let initialParams: Record<string, ParamValue> = (input.params ?? {}) as Record<string, ParamValue>;
  let uiDemo: PreparedUiDemo | undefined;

  if (input.from_block !== undefined) {
    if (input.from_block === "ui-demo") {
      uiDemo = await prepareUiDemoWrite(session, { ...(targetClip?.params ?? {}), ...initialParams }, durSec);
      if (!uiDemo.ok) return { findings: uiDemo.findings, duration_f: initialDurationF };
      if (uiDemo.normalizedSteps !== undefined) initialParams = { ...initialParams, steps: uiDemo.normalizedSteps };
    }
    const existing = targetClip?.scene && targetClip.blockId === input.from_block ? targetClip : undefined;
    const inst = instantiateMotionBlock(input.from_block, { ...existing?.params, ...initialParams }, {
      width: working.settings.width, height: working.settings.height, brand,
      ...(uiDemo?.frameHtml !== undefined ? { frameHtml: uiDemo.frameHtml } : {}),
    });
    rawHtml = inst.html;
    scene = existing && existing.params.phase === inst.params.phase ? existing.scene : inst.scene;
    explicitDefs = explicitDefs ?? inst.paramDefs;
    initialParams = { ...inst.params, ...initialParams };
  } else {
    rawHtml = input.html!;
  }

  const sanitized = sanitizeMotionHtml(rawHtml);
  if (!sanitized.ok) return { findings: sanitized.findings, duration_f: initialDurationF };

  const paramDefs = inferParamDefs(sanitized.html, explicitDefs);
  const declaredKeys = new Set(paramDefs.map((d) => d.key));
  const baseExistingParams: Record<string, unknown> = {};
  if (targetClip) {
    for (const [k, val] of Object.entries(targetClip.params)) if (declaredKeys.has(k)) baseExistingParams[k] = val;
  }
  const paramCheck = validateMotionParams(paramDefs, { ...baseExistingParams, ...initialParams });
  const lintFindings = lintMotionFragment(sanitized.html, { paramDefs, durationSec: durSec, fps: working.settings.fps });
  const findings = [...(uiDemo?.findings ?? []), ...sanitized.findings, ...paramCheck.findings, ...lintFindings];
  if (findings.some((f) => f.level === "error")) return { findings, duration_f: initialDurationF };

  const utf8Bytes = Buffer.from(sanitized.html, "utf8");
  const sourceHash = computeImageHash(utf8Bytes);
  const sourceRef = { hash: sourceHash, ext: "html", bytes: utf8Bytes.length };
  const nextAssets = resolveMotionImageAssets(session, paramDefs, paramCheck.params, targetClip?.assets, sanitized.html);
  if (uiDemo?.frameAsset) nextAssets.frame = uiDemo.frameAsset;
  const baseVersion = targetClip ? motionVersion(targetClip) : undefined;
  if (targetClip && input.allow_discard !== true) {
    const discard = motionDiscard(targetClip, { scene, declaredKeys });
    if (discard.layers.length > 0 || discard.params.length > 0) {
      return discardMotionResult(discard, baseVersion!, findings, initialDurationF);
    }
  }

  const originalSourceHash = targetClip?.source.hash;
  const groupKey = targetClip ? motionGroupKey(targetClip) : undefined;
  const newGroupId = `sg${randomBytes(9).toString("base64url")}`;
  const explicitParams: Record<string, ParamValue> = {
    ...((input.params ?? {}) as Record<string, ParamValue>),
    ...(uiDemo?.normalizedSteps !== undefined ? { steps: uiDemo.normalizedSteps } : {}),
  };
  const peerOpts: SharedPeerOpts | undefined = targetClip && input.shared_scope === "all" && originalSourceHash && groupKey
    ? {
        targetClipId: targetClip.id, originalSourceHash, groupKey, newGroupId, allowDiscard: input.allow_discard === true,
        source: sourceRef, paramDefs, declaredKeys,
        explicitParams, baseAssets: nextAssets, scene,
        ...(input.from_block !== undefined ? { blockId: input.from_block } : {}),
        resolvePeerAssets: (peerParams: Record<string, ParamValue>) =>
          resolveMotionImageAssets(session, paramDefs, peerParams, nextAssets, sanitized.html),
        validateParams: (values: Record<string, unknown>) => validateMotionParams(paramDefs, values),
      }
    : undefined;

  const replacedSource = originalSourceHash !== undefined && originalSourceHash !== sourceHash;
  let writtenClip: MotionClip;
  if (targetClip) {
    if (scene) targetClip.scene = scene === targetClip.scene ? scene : { ...scene, revision: (targetClip.scene?.revision ?? 0) + 1 };
    else delete targetClip.scene;
    Object.assign(targetClip, {
      source: sourceRef, revision: targetClip.revision + 1, paramDefs, params: paramCheck.params, assets: nextAssets,
      ...(input.from_block !== undefined ? { blockId: input.from_block } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
    });
    if (replacedSource) {
      clearMotionSourceMetadata(targetClip);
      if (peerOpts) targetClip.sourceGroupId = newGroupId;
    }
    if (peerOpts) {
      const peerCheck = propagateSharedMotionPeers(working, peerOpts);
      if ("conflict" in peerCheck) {
        return discardMotionResult(peerCheck.conflict, baseVersion!, findings, initialDurationF, peerCheck.conflict.clips);
      }
    }
    writtenClip = structuredClone(targetClip);
  } else {
    const defaultScope = input.from_block ? getMotionBlockMeta(input.from_block)?.scope : undefined;
    writtenClip = {
      id: allocMotionId(usedIds, input.place!.id), type: "motion", track: targetTrack.id, start: startF, dur: durF,
      ...(input.name !== undefined ? { name: input.name } : {}),
      blockId: input.from_block ?? null, source: sourceRef, revision: 1,
      params: paramCheck.params, paramDefs, assets: nextAssets, scope: input.scope ?? defaultScope ?? "overlay",
      ...(scene && { scene }),
    };
    working.clips.push(writtenClip);
  }

  const blobBytes = mediaByteSizes(session.project);
  if (uiDemo?.frameAsset?.hash && !blobBytes.has(uiDemo.frameAsset.hash)) blobBytes.set(uiDemo.frameAsset.hash, 1024);
  blobBytes.set(sourceHash, utf8Bytes.length);
  const violations = validate(working, { blobBytes });
  if (violations.length > 0) throw new HostError("invalid_arguments", violations[0]!.message);

  session.assertLive();
  await uiDemo?.writeBlobs?.();
  await writeOnce(session.dir, `media/${sourceHash.slice(0, 2)}/${sourceHash}.html`, sanitized.html);
  session.assertLive();

  const written = new Set<keyof MotionClip>(["source", "revision", "paramDefs", "params", "assets", "scene"]);
  if (replacedSource) for (const k of ["sourcePath", "sourceDurationMs", "beats", "sourceGroupId"] as const) written.add(k);
  if (input.from_block !== undefined) written.add("blockId");
  if (input.name !== undefined) written.add("name");
  if (input.scope !== undefined) written.add("scope");
  const rebased = rebaseMotionWrite(session, { working, targetClip, baseVersion, writtenClip, written, blobBytes });
  if ("conflict" in rebased) return rebased;
  const fresh = rebased.timeline;
  let affectedPeers: string[] = [];
  if (peerOpts) {
    const peerResult = propagateSharedMotionPeers(fresh, peerOpts);
    if ("conflict" in peerResult) {
      const liveTarget = fresh.clips.find((c) => c.id === targetClip!.id) as MotionClip;
      return discardMotionResult(peerResult.conflict, motionVersion(liveTarget), findings, timelineDurationFrames(fresh.clips), peerResult.conflict.clips);
    }
    affectedPeers = peerResult.updated;
  }
  if (affectedPeers.length > 0) {
    const freshViolations = validate(fresh, { blobBytes });
    if (freshViolations.length > 0) throw new HostError("conflict", freshViolations[0]!.message);
  }

  // Everything from the re-read to here is synchronous: derived media is published only with the commit.
  uiDemo?.publish?.();
  commitTimelineOrigin(session, { actor, runId, label: "Write motion graphic" }, fresh);
  const affectedClips = [writtenClip.id, ...affectedPeers];
  return {
    clip: writtenClip, version: motionVersion(writtenClip), source_hash: sourceHash, findings,
    duration_f: timelineDurationFrames(fresh.clips),
    ...(affectedClips.length > 1 ? { affected_clips: affectedClips } : {}),
  };
}
