import {
  derivedFillKey,
  type NodeMedia,
  type SceneNode,
} from "@exec-studio/scene-graph";
import { HostError } from "../errors";
import type { GenerationOutput } from "../generation-schema";
import type { ProjectSession } from "../session";
import { plugin } from "./generation-state";
import { imageFill, mediaKindOf } from "./media";

/** Soft corners shared by generation placeholders and audio clips, so the canvas reads as cards. */
export const GENERATED_CARD_RADIUS = 12;

const invalid = (message: string) => new HostError("invalid_arguments", message);

function audioPlaceholderFill() {
  return {
    type: "SOLID" as const,
    color: { r: 0.1, g: 0.1, b: 0.12, a: 1 },
    opacity: 1,
    visible: true,
  };
}

export function completeAudioPlaceholder(
  session: ProjectSession,
  generationId: string,
  node: SceneNode,
  output: Extract<GenerationOutput, { kind: "audio" }>,
) {
  const registered = session.project.media.get(output.hash);
  if (!registered || mediaKindOf(registered) !== "audio") {
    throw invalid("Audio output is not registered.");
  }
  const media: NodeMedia = {
    kind: "audio",
    hash: output.hash,
    ext: output.ext,
    durationMs: output.durationMs,
    ...(output.trimOutMs !== undefined ? { trimOutMs: output.trimOutMs } : {}),
    ...(output.fadeOutMs !== undefined ? { fadeOutMs: output.fadeOutMs } : {}),
    hasAudio: true,
    width: node.width,
    height: node.height,
  };
  session.editor.graph.updateNode(node.id, {
    name: node.name.replace(" · generating", ""),
    cornerRadius: GENERATED_CARD_RADIUS,
    fills: [
      audioPlaceholderFill(),
      ...imageFill(derivedFillKey(output.hash, "audio"), "FIT"),
    ],
    media,
    pluginData: [
      ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
      ...plugin(generationId, "done"),
    ],
  });
}
