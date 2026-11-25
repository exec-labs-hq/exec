import { isMotionScene, type MotionClip, type SceneEdit } from "exec-video/model";
import type { ProjectSession } from "../session";
import { failOp } from "./timeline-place";
import { resolveDirectMediaSource } from "./timeline-validate";

export function applySceneEdit(session: ProjectSession, clip: MotionClip, edit: SceneEdit): void {
  const current = clip.scene;
  if (!current) failOp("invalid_op", "This clip does not have editable layers.");
  if (edit === null || typeof edit !== "object" || Object.keys(edit).some((key) => key !== "expectedRevision" && key !== "layers")) {
    failOp("invalid_op", "Scene change is invalid.");
  }
  if (edit.expectedRevision !== current.revision) {
    failOp("violation", "The scene changed. Review the latest layers and try again.");
  }
  const next = { ...current, revision: current.revision + 1, layers: edit.layers };
  if (!isMotionScene(next)) failOp("invalid_op", "Check the scene's layer timing, properties, or keyframes.");
  const anchored = new Map(current.layers.flatMap((layer) => layer.kind === "element" ? [[layer.id, layer] as const] : []));
  for (const layer of next.layers) {
    if (layer.kind === "element") {
      const old = anchored.get(layer.id);
      if (!old || old.anchor !== layer.anchor || JSON.stringify(old.textParams) !== JSON.stringify(layer.textParams)) {
        failOp("invalid_op", "A template layer's source cannot change.");
      }
      if (old.x !== layer.x || old.y !== layer.y || old.width !== layer.width || old.height !== layer.height || old.origin !== layer.origin) {
        failOp("invalid_op", "Element layer anchor bounds (x, y, width, height, origin) are fixed; offset or animate the layer with keyframes (x, y, scale, rotation, opacity) instead.");
      }
    } else if (layer.kind === "image") {
      const resolved = resolveDirectMediaSource(session, layer.source);
      if (!resolved.ok || resolved.value.mediaKind !== "image" || resolved.value.src.ext !== layer.source.ext) {
        failOp("invalid_op", "Choose an image from this video's media library.");
      }
    }
  }
  clip.scene = structuredClone(next);
}

export function changesScenePhase(clip: MotionClip, next: unknown): boolean {
  return clip.scene !== undefined && clip.blockId === "agent-relay" && next !== undefined && next !== clip.params.phase;
}
