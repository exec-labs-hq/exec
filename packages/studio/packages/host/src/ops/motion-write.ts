import { randomBytes } from "node:crypto";
import { readTimeline } from "@exec-studio/project";
import { writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import {
  formatTimelineId,
  framesToSec,
  isValidTimelineId,
  timelineDurationFrames,
  validate,
  type MotionClip,
  type ParamDef,
  type ParamValue,
  type Track,
} from "exec-video/model";
import * as v from "valibot";
import { HostError } from "../errors";
import { finite } from "../schema";
import type { ProjectSession } from "../session";
import {
  commitTimelineOrigin,
  getMotionBlockMeta,
  inferParamDefs,
  instantiateMotionBlock,
  lintMotionFragment,
  MAX_MOTION_WIRE_HTML_BYTES,
  sanitizeMotionHtml,
  validateMotionParams,
} from "./motion-contract";
import {
  collectProjectBrand,
  prepareUiDemoWrite,
  resolveMotionImageAssets,
  type PreparedUiDemo,
} from "./motion-uidemo";
import { mediaByteSizes } from "./timeline-validate";

const paramScalar = v.union([v.string(), finite, v.boolean()]);
const paramType = v.picklist(["text", "color", "number", "enum", "image", "font", "bool"]);

export const hostParamDefSchema = v.strictObject({
  key: v.pipe(v.string(), v.minLength(1), v.maxLength(64), v.regex(/^[a-zA-Z_][a-zA-Z0-9_-]*$/)),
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
  params: v.optional(v.record(v.pipe(v.string(), v.minLength(1), v.maxLength(64)), paramScalar)),
  params_def: v.optional(v.pipe(v.array(hostParamDefSchema), v.maxLength(64))),
  clip: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
  place: v.optional(placeSchema),
  name: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(256))),
  scope: v.optional(v.picklist(["full", "overlay"])),
});

function allocMotionId(used: Set<string>, requested?: string): string {
  if (requested !== undefined) {
    if (!isValidTimelineId(requested) || used.has(requested)) {
      throw new HostError("invalid_arguments", `Timeline id "${requested}" is invalid or already in use.`);
    }
    used.add(requested);
    return requested;
  }
  for (let i = 0; i < 16; i++) {
    const candidate = formatTimelineId(randomBytes(12), 12);
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  throw new HostError("invalid_arguments", "Could not allocate a unique timeline id.");
}

export async function executeMotionWriteTool(
  session: ProjectSession,
  rawArgs: Record<string, unknown>,
  actor: string,
  runId?: string,
  expectDoor?: "read" | "write",
): Promise<unknown> {
  if (expectDoor === "read") {
    throw new HostError("invalid_arguments", "This tool changes the canvas. Use canvas_apply.");
  }
  const parsed = v.safeParse(motionWriteSchema, rawArgs);
  if (!parsed.success) {
    throw new HostError("invalid_arguments", "Canvas tool arguments are invalid.");
  }
  const input = parsed.output;
  const hasHtml = input.html !== undefined;
  const hasBlock = input.from_block !== undefined;
  const hasClip = input.clip !== undefined;
  const hasPlace = input.place !== undefined;
  if (hasHtml === hasBlock || hasClip === hasPlace) {
    throw new HostError(
      "invalid_arguments",
      "Pass exactly one of html or from_block, and exactly one of clip or place.",
    );
  }
  if (input.html !== undefined && Buffer.byteLength(input.html, "utf8") > MAX_MOTION_WIRE_HTML_BYTES) {
    throw new HostError("invalid_arguments", "Motion HTML exceeds the 256 KiB wire limit.");
  }

  const working = structuredClone(readTimeline(session.project.doc));
  const initialDurationF = timelineDurationFrames(working.clips);
  const usedIds = new Set<string>([
    ...working.tracks.map((t) => t.id),
    ...working.clips.map((c) => c.id),
  ]);

  let targetClip: MotionClip | undefined;
  let targetTrack: Track;
  let startF: number;
  let durF: number;

  if (input.clip !== undefined) {
    const found = working.clips.find((c) => c.id === input.clip);
    if (!found) throw new HostError("not_found", `Clip "${input.clip}" was not found.`);
    if (found.type !== "motion") {
      throw new HostError("invalid_arguments", `Clip "${input.clip}" is not a motion clip.`);
    }
    const track = working.tracks.find((t) => t.id === found.track);
    if (!track) throw new HostError("not_found", `Track "${found.track}" was not found.`);
    if (track.locked) throw new HostError("invalid_arguments", `Track "${track.id}" is locked.`);
    targetClip = found;
    targetTrack = track;
    startF = found.start;
    durF = found.dur;
  } else {
    const place = input.place!;
    if (place.track !== undefined) {
      const explicitTrack = working.tracks.find((t) => t.id === place.track);
      if (!explicitTrack) throw new HostError("not_found", `Track "${place.track}" was not found.`);
      if (explicitTrack.locked) throw new HostError("invalid_arguments", `Track "${explicitTrack.id}" is locked.`);
      if (explicitTrack.kind !== "motion") {
        throw new HostError("invalid_arguments", `Track "${explicitTrack.id}" is a ${explicitTrack.kind} track, not motion.`);
      }
      targetTrack = explicitTrack;
    } else {
      const anyMotion = working.tracks.filter((t) => t.kind === "motion");
      const unlocked = anyMotion.find((t) => !t.locked);
      if (unlocked) {
        targetTrack = unlocked;
      } else if (anyMotion.length > 0) {
        throw new HostError("invalid_arguments", "All motion tracks are locked.");
      } else {
        const trackId = allocMotionId(usedIds);
        targetTrack = {
          id: trackId,
          kind: "motion",
          name: "Motion",
          order: working.tracks.length,
          muted: false,
          locked: false,
          gainDb: 0,
        };
        working.tracks.push(targetTrack);
      }
    }
    const trackClips = working.clips.filter((c) => c.track === targetTrack.id);
    startF = place.start === "end" ? timelineDurationFrames(trackClips) : place.start;
    durF = place.dur;
  }

  const durSec = framesToSec(durF, working.settings.fps);
  const brand = collectProjectBrand(session);
  let rawHtml: string;
  let explicitDefs: ParamDef[] | undefined = input.params_def as ParamDef[] | undefined;
  let initialParams: Record<string, ParamValue> = (input.params ?? {}) as Record<string, ParamValue>;
  let uiDemo: PreparedUiDemo | undefined;

  if (input.from_block !== undefined) {
    if (input.from_block === "ui-demo") {
      uiDemo = await prepareUiDemoWrite(session, { ...(targetClip?.params ?? {}), ...initialParams }, durSec);
      if (!uiDemo.ok) return { findings: uiDemo.findings, duration_f: initialDurationF };
      if (uiDemo.normalizedSteps !== undefined) initialParams = { ...initialParams, steps: uiDemo.normalizedSteps };
    }
    const inst = instantiateMotionBlock(input.from_block, initialParams, {
      width: working.settings.width,
      height: working.settings.height,
      brand,
      ...(uiDemo?.frameHtml !== undefined ? { frameHtml: uiDemo.frameHtml } : {}),
    });
    rawHtml = inst.html;
    explicitDefs = explicitDefs ?? inst.paramDefs;
    initialParams = { ...inst.params, ...initialParams };
  } else {
    rawHtml = input.html!;
  }

  const sanitized = sanitizeMotionHtml(rawHtml);
  if (!sanitized.ok) {
    return { findings: sanitized.findings, duration_f: initialDurationF };
  }

  const paramDefs = inferParamDefs(sanitized.html, explicitDefs);
  const declaredKeys = new Set(paramDefs.map((d) => d.key));
  const baseExistingParams: Record<string, unknown> = {};
  if (targetClip) {
    for (const [k, val] of Object.entries(targetClip.params)) {
      if (declaredKeys.has(k)) baseExistingParams[k] = val;
    }
  }
  const paramCheck = validateMotionParams(paramDefs, { ...baseExistingParams, ...initialParams });
  const lintFindings = lintMotionFragment(sanitized.html, {
    paramDefs,
    durationSec: durSec,
    fps: working.settings.fps,
  });
  const findings = [...(uiDemo?.findings ?? []), ...sanitized.findings, ...paramCheck.findings, ...lintFindings];
  if (findings.some((f) => f.level === "error")) {
    return { findings, duration_f: initialDurationF };
  }

  const utf8Bytes = Buffer.from(sanitized.html, "utf8");
  const sourceHash = computeImageHash(utf8Bytes);
  const sourceRef = { hash: sourceHash, ext: "html", bytes: utf8Bytes.length };
  const nextAssets = resolveMotionImageAssets(session, paramDefs, paramCheck.params, targetClip?.assets);
  if (uiDemo?.frameAsset) nextAssets.frame = uiDemo.frameAsset;

  let writtenClip: MotionClip;
  if (targetClip) {
    Object.assign(targetClip, {
      source: sourceRef, revision: targetClip.revision + 1, paramDefs, params: paramCheck.params, assets: nextAssets,
      ...(input.from_block !== undefined ? { blockId: input.from_block } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
    });
    writtenClip = structuredClone(targetClip);
  } else {
    const defaultScope = input.from_block ? getMotionBlockMeta(input.from_block)?.scope : undefined;
    writtenClip = {
      id: allocMotionId(usedIds, input.place!.id),
      type: "motion",
      track: targetTrack.id,
      start: startF,
      dur: durF,
      ...(input.name !== undefined ? { name: input.name } : {}),
      blockId: input.from_block ?? null,
      source: sourceRef,
      revision: 1,
      params: paramCheck.params,
      paramDefs,
      assets: nextAssets,
      scope: input.scope ?? defaultScope ?? "overlay",
    };
    working.clips.push(writtenClip);
  }

  const blobBytes = mediaByteSizes(session.project);
  if (uiDemo?.frameAsset?.hash && !blobBytes.has(uiDemo.frameAsset.hash)) blobBytes.set(uiDemo.frameAsset.hash, 1024);
  blobBytes.set(sourceHash, utf8Bytes.length);
  const violations = validate(working, { blobBytes });
  if (violations.length > 0) {
    throw new HostError("invalid_arguments", violations[0]!.message);
  }

  session.assertLive();
  await uiDemo?.commitSideEffects?.();
  await writeOnce(session.dir, `media/${sourceHash.slice(0, 2)}/${sourceHash}.html`, sanitized.html);
  session.assertLive();

  commitTimelineOrigin(session, { actor, runId, label: "Write motion graphic" }, working);
  return {
    clip: writtenClip,
    source_hash: sourceHash,
    findings,
    duration_f: timelineDurationFrames(working.clips),
  };
}
