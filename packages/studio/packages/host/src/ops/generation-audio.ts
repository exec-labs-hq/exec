import {
  derivedFillKey,
  type Fill,
  type NodeMedia,
  type SceneNode,
} from "@exec-studio/scene-graph";
import type { Origin } from "@exec-studio/sync";
import { assertPageEditable } from "../admission";
import { HostError } from "../errors";
import type { GenerationOutput, GenerationRequest } from "../generation-schema";
import type { ProjectSession } from "../session";
import { plugin } from "./generation-state";
import { imageFill, mediaKindOf } from "./media";
import type { PlacementPlan } from "./placement";
import { firstFree, flow, GAP } from "./placement-layout";

export const GENERATED_AUDIO_WIDTH = 320;
export const GENERATED_AUDIO_HEIGHT = 96;

const invalid = (message: string) => new HostError("invalid_arguments", message);

export function audioPlaceholderFill(): Fill {
  return {
    type: "SOLID",
    color: { r: 0.1, g: 0.1, b: 0.12, a: 1 },
    opacity: 1,
    visible: true,
  };
}

function pageOf(session: ProjectSession, node: SceneNode) {
  return session.editor.graph.closest(node.id, (item) => item.type === "CANVAS")?.id;
}

const isPage = (session: ProjectSession) => (id: string) =>
  session.editor.graph.getNode(id)?.type === "CANVAS";

function basePage(session: ProjectSession, origin: Origin) {
  const exists = isPage(session);
  if (origin.runId) {
    const pageId = session.runs.get(origin.runId)?.pageId;
    if (!pageId) throw new HostError("not_found", "Canvas run does not exist.");
    return { pageId, ...session.viewports.snapshot(pageId, exists), fixed: true };
  }
  if (origin.clientId) {
    const view = session.client(origin.clientId).viewport;
    if (view && exists(view.pageId)) return { ...view, fixed: true };
    return {
      pageId: session.editor.state.currentPageId,
      rect: undefined,
      obstacles: undefined,
      fixed: false,
    };
  }
  const pageId = session.editor.state.currentPageId;
  return { pageId, ...session.viewports.snapshot(pageId, exists), fixed: false };
}

export function planAudioPlacement(
  session: ProjectSession,
  origin: Origin,
  request: GenerationRequest,
): PlacementPlan {
  const graph = session.editor.graph;
  const labelText = request.kind === "voice" ? request.text : request.prompt;
  if (!labelText?.trim()) throw invalid("Describe the audio to generate.");
  if ([request.target, request.near, request.group, request.at].filter(Boolean).length > 1) {
    throw invalid("Choose one placement target.");
  }
  if (request.target) throw invalid("Audio cannot fill an existing layer.");

  const lookup = (nodeId: string) => {
    const node = graph.getNode(nodeId);
    if (!node) throw new HostError("not_found", "Canvas placement target does not exist.");
    return node;
  };
  const near = request.near ? lookup(request.near) : undefined;
  const group = request.group ? lookup(request.group) : undefined;
  const refs = request.refs.map(lookup);
  if (group && !["GROUP", "FRAME"].includes(group.type)) {
    throw invalid("Choose a group or frame to place into.");
  }

  const base = basePage(session, origin);
  const anchor = near ?? group;
  const anchorPage = anchor ? pageOf(session, anchor) : undefined;
  if (anchor && !anchorPage) throw invalid("Canvas placement target is invalid.");
  if (anchorPage && base.fixed && anchorPage !== base.pageId) {
    throw invalid("Canvas placement target is on another page.");
  }
  const pageId = anchorPage ?? base.pageId;
  const rect =
    anchorPage && !base.fixed
      ? origin.clientId
        ? undefined
        : session.viewports.recent(pageId, isPage(session))
      : base.rect;
  if (refs.some((node) => pageOf(session, node) !== pageId)) {
    throw invalid("Reference audio clips must be on the same page.");
  }
  assertPageEditable(session, pageId);
  session.reservations.check(origin.actor, { page: pageId });

  const size = { width: GENERATED_AUDIO_WIDTH, height: GENERATED_AUDIO_HEIGHT };
  const name =
    labelText.split(/\s+/).filter(Boolean).slice(0, 4).join(" ") || "Audio";

  if (group) {
    const children = graph.getChildren(group.id);
    const right = children.reduce((max, child) => Math.max(max, child.x + child.width), 0);
    const top = children.length ? Math.min(...children.map((child) => child.y)) : 0;
    const spot = flow([size], children.length ? right + GAP : 0, top)[0]!;
    return {
      pageId,
      mode: "group",
      items: [{ name, ...size, x: spot.x, y: spot.y, parentId: group.id }],
    };
  }
  if (near) {
    return {
      pageId,
      mode: "near",
      items: [
        {
          name,
          ...size,
          x: near.x + near.width + GAP,
          y: near.y,
          parentId: near.parentId ?? pageId,
        },
      ],
    };
  }
  const candidate = request.at
    ? { x: request.at.x, y: request.at.y }
    : rect
    ? { x: rect.x + (rect.width - size.width) / 2, y: rect.y + (rect.height - size.height) / 2 }
    : { x: 0, y: 0 };
  const spot = firstFree(
    graph,
    pageId,
    candidate,
    size,
    request.at?.x ?? rect?.x ?? 0,
    base.obstacles,
  );
  return {
    pageId,
    mode: "free",
    items: [{ name, ...size, x: spot.x, y: spot.y, parentId: pageId }],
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
