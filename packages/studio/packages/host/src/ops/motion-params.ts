import { readTimeline } from "@exec-studio/project";
import { validateUiDemoSteps } from "exec-video/blocks";
import { framesToSec, validate, type ParamDef } from "exec-video/model";
import * as v from "valibot";
import { HostError } from "../errors";
import { finite } from "../schema";
import type { ProjectSession } from "../session";
import { commitTimelineOrigin, validateMotionParams } from "./motion-contract";
import { resolveMotionImageAssets } from "./motion-uidemo";
import { hostParamDefSchema } from "./motion-write";
import { changesScenePhase } from "./timeline-scene";
import { mediaByteSizes } from "./timeline-validate";

const paramScalar = v.union([v.string(), finite, v.boolean()]);

const motionParamsArgsSchema = v.strictObject({
  clip: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  defs: v.optional(v.pipe(v.array(hostParamDefSchema), v.maxLength(64))),
  values: v.optional(v.record(v.pipe(v.string(), v.minLength(1), v.maxLength(64)), paramScalar)),
});

function validateDefDefaults(defs: readonly ParamDef[]): void {
  const seen = new Set<string>();
  for (const def of defs) {
    if (seen.has(def.key)) {
      throw new HostError("invalid_arguments", `Duplicate parameter definition "${def.key}".`);
    }
    seen.add(def.key);
    if (def.min !== undefined && def.max !== undefined && def.min > def.max) {
      throw new HostError("invalid_arguments", `Parameter "${def.key}" min cannot exceed max.`);
    }
  }
  const defaultCheck = validateMotionParams(
    defs,
    Object.fromEntries(defs.map((d) => [d.key, d.default])),
  );
  if (!defaultCheck.ok) {
    throw new HostError(
      "invalid_arguments",
      defaultCheck.findings[0]?.message ?? "Motion parameter defaults are invalid.",
    );
  }
}

export async function executeMotionParamsTool(
  session: ProjectSession,
  rawArgs: Record<string, unknown>,
  actor: string,
  runId?: string,
  expectDoor?: "read" | "write",
): Promise<unknown> {
  if (expectDoor === "read") {
    throw new HostError("invalid_arguments", "This tool changes the canvas. Use canvas_apply.");
  }
  if (Object.hasOwn(rawArgs, "path") || Object.hasOwn(rawArgs, "url")) {
    throw new HostError("invalid_arguments", "Canvas tool arguments are invalid. Use canvas_tool_schema to see them.");
  }
  const parsed = v.safeParse(motionParamsArgsSchema, rawArgs);
  if (!parsed.success || (parsed.output.defs === undefined && parsed.output.values === undefined)) {
    throw new HostError("invalid_arguments", "Canvas tool arguments are invalid. Use canvas_tool_schema to see them.");
  }
  const input = parsed.output;
  const working = structuredClone(readTimeline(session.project.doc));
  const clip = working.clips.find((c) => c.id === input.clip);
  if (!clip) throw new HostError("not_found", `Clip "${input.clip}" was not found.`);
  if (clip.type !== "motion") {
    throw new HostError("invalid_arguments", `Clip "${input.clip}" is not a motion clip.`);
  }
  const track = working.tracks.find((t) => t.id === clip.track);
  if (!track) throw new HostError("not_found", `Track "${clip.track}" was not found.`);
  if (track.locked) throw new HostError("invalid_arguments", `Track "${track.id}" is locked.`);

  const nextDefs: ParamDef[] = input.defs
    ? (input.defs.map((d) => structuredClone(d)) as ParamDef[])
    : clip.paramDefs;
  validateDefDefaults(nextDefs);

  const allowedKeys = new Set(nextDefs.map((d) => d.key));
  const retainedExisting: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(clip.params)) {
    if (allowedKeys.has(k)) retainedExisting[k] = val;
  }

  const check = validateMotionParams(nextDefs, { ...retainedExisting, ...(input.values ?? {}) });
  if (changesScenePhase(clip, check.params.phase) || (clip.scene && Object.hasOwn(clip.params, "phase") && !Object.hasOwn(check.params, "phase"))) {
    throw new HostError("invalid_arguments", "This template scene has a fixed chapter.");
  }
  if (!check.ok) {
    throw new HostError(
      "invalid_arguments",
      check.findings[0]?.message ?? "Motion parameters are invalid.",
    );
  }

  if (clip.blockId === "ui-demo" && input.values?.steps !== undefined) {
    const stepCheck = validateUiDemoSteps(input.values.steps, {
      durationSec: framesToSec(clip.dur, working.settings.fps),
    });
    if (!stepCheck.ok) {
      throw new HostError("invalid_arguments", stepCheck.findings[0]?.message ?? "UI demo steps are invalid.");
    }
    check.params.steps = JSON.stringify(stepCheck.steps);
  }

  clip.paramDefs = nextDefs;
  clip.params = check.params;
  const extraKeys = clip.source.ext === "motion3d" ? new Set(Object.keys(clip.assets)) : undefined;
  clip.assets = resolveMotionImageAssets(session, nextDefs, check.params, clip.assets, undefined, extraKeys);

  const violations = validate(working, { blobBytes: mediaByteSizes(session.project) });
  if (violations.length > 0) {
    throw new HostError("invalid_arguments", violations[0]!.message);
  }

  commitTimelineOrigin(session, { actor, runId, label: "Update motion parameters" }, working);
  return {
    clip: structuredClone(clip),
    paramDefs: clip.paramDefs,
    params: clip.params,
  };
}
