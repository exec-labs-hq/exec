import { readTimeline } from "@exec-studio/project";
import { SCENE_IMAGE_EXTENSIONS, timelineDurationFrames } from "exec-video/model";
import { GLB_EXT } from "exec-video/scene3d";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { findMotionClip } from "./motion-version";
import { patchMotion3DOp } from "./motion3d-ops";
import { isSafeAssetKey, readAndValidateGlbAsset } from "./motion-write-3d";
import { resolveDirectMediaSource } from "./timeline-validate";

export async function executeMotion3DPatchTool(
  session: ProjectSession,
  args: {
    clipId: string;
    expectedVersion: string;
    sharedScope?: "single" | "all";
    rawAssets?: Readonly<Record<string, string>>;
    ops: readonly Record<string, unknown>[];
    actor: string;
    runId?: string;
  },
): Promise<unknown> {
  const assets: Record<string, { hash: string; ext: string; bytes?: number }> = {};
  for (const [key, hash] of Object.entries(args.rawAssets ?? {})) {
    if (!isSafeAssetKey(key)) throw new HostError("invalid_arguments", `Invalid asset key "${key}".`);
    const img = resolveDirectMediaSource(session, { hash });
    if (img.ok && img.value.mediaKind === "image" && SCENE_IMAGE_EXTENSIONS.has(img.value.src.ext)) {
      assets[key] = { hash: img.value.src.hash, ext: img.value.src.ext, ...(typeof img.value.src.bytes === "number" ? { bytes: img.value.src.bytes } : {}) };
      continue;
    }
    const glb = await readAndValidateGlbAsset(session, hash);
    if (!glb.ok) throw new HostError("invalid_arguments", `Asset "${key}": ${glb.message}`);
    assets[key] = { hash: glb.ref.hash, ext: GLB_EXT, bytes: glb.ref.bytes };
  }
  const res = await patchMotion3DOp(session, {
    projectId: session.id,
    actor: args.actor,
    ...(args.runId ? { runId: args.runId } : {}),
    clipId: args.clipId,
    expectedVersion: args.expectedVersion,
    ...(args.sharedScope ? { sharedScope: args.sharedScope } : {}),
    ...(Object.keys(assets).length > 0 ? { assets } : {}),
    ops: args.ops,
  });
  const tl = readTimeline(session.project.doc);
  const committed = findMotionClip(tl, res.clip);
  return {
    clip: committed ?? { id: res.clip },
    version: res.version,
    source_hash: res.sourceHash,
    findings: [],
    duration_f: timelineDurationFrames(tl.clips),
    ...(res.affectedClips.length > 1 ? { affected_clips: res.affectedClips } : {}),
  };
}
