import { createHash } from "node:crypto";
import type { SceneGraph, SceneNode } from "@exec-studio/scene-graph";
import type { Rect } from "@exec-studio/scene-graph/primitives";
import { colorToHex } from "@exec-studio/scene-graph/color";
import { isArrowCap } from "@exec-studio/scene-graph/arrow-caps";
import { getAxisAlignedWorldBounds, getNodeLocalMatrix } from "@exec-studio/scene-graph/coordinate";
import Matrix from "@exec-studio/scene-graph/matrix";
import { drawingLink, drawingPageBackground, sketchBindings, MAX_SKETCH_POINTS } from "@exec-studio/core/sketch";
import { readPluginData } from "@exec-studio/scene-graph/plugin-data/field";
import { OPEN_PENCIL_PLUGIN_DATA } from "@exec-studio/scene-graph/plugin-data/fields";
import type { ProjectSession } from "../../session";
import { HostError } from "../../errors";
import type { DrawingArgs } from "./schema";

const kinds: Partial<Record<SceneNode["type"], string>> = {
  RECTANGLE: "rectangle", ELLIPSE: "ellipse", TEXT: "text", LINE: "line", GROUP: "group",
};
function intersects(node: SceneNode, graph: SceneGraph, region: Rect) {
  const box = getAxisAlignedWorldBounds(node, graph);
  const pad = (node.strokes[0]?.weight ?? 0) * (sketchBindings(node) ? 4 : 1);
  return box.x + box.width + pad >= region.x && box.y + box.height + pad >= region.y &&
    box.x - pad <= region.x + region.width && box.y - pad <= region.y + region.height;
}

function fillPattern(fills: SceneNode["fills"]) {
  const hatch = (paint: SceneNode["fills"][number] | undefined, cross: boolean) => {
    const transform = paint?.gradientTransform;
    return paint?.type === "GRADIENT_LINEAR" && paint.gradientStops?.length === 50 &&
      transform?.m00 === 1 && transform.m11 === 1 && transform.m02 === 0 &&
      transform.m01 === (cross ? 1 : -1) && transform.m10 === (cross ? -1 : 1) &&
      transform.m12 === (cross ? 1 : 0);
  };
  if (fills.length === 1 && hatch(fills[0], false)) return "hatch";
  if (fills.length === 2 && hatch(fills[0], false) && hatch(fills[1], true)) return "crosshatch";
  if (fills.length === 1 && fills[0].type === "SOLID") return "solid";
  return undefined;
}

export function drawingElements(
  session: ProjectSession, pageId: string, query: Pick<DrawingArgs<"read_drawing">, "ids" | "region">,
) {
  const graph = session.editor.graph;
  const roots = session.editor.graph.getNode(pageId)!.childIds;
  const requested = query.ids ? new Set(query.ids) : undefined;
  const result: SceneNode[] = [];
  const pending = [...roots].reverse();
  while (pending.length) {
    const node = graph.getNode(pending.pop()!)!;
    const selected = requested ? requested.delete(node.id) : !node.internalOnly;
    if (selected && (!query.region || intersects(node, graph, query.region))) result.push(node);
    for (let i = node.childIds.length - 1; i >= 0; i--) pending.push(node.childIds[i]);
  }
  if (requested?.size) throw new HostError("not_found", "A drawing element could not be found.");
  return result;
}

function element(node: SceneNode, graph: SceneGraph) {
  const binding = sketchBindings(node);
  const link = drawingLink(node);
  const { id, name, x, y, width, height, rotation, visible, locked } = node;
  const stroke = node.strokes[0];
  const fill = node.fills[0];
  const dash = stroke?.dashPattern?.[0];
  const cap = stroke?.cap ?? node.strokeCap;
  const pattern = node.type === "TEXT" ? undefined : fillPattern(node.fills);
  const freehand = readPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.drawingStroke) === true ||
    node.type === "VECTOR" && node.name === "Stroke" && node.vectorNetwork?.regions.length === 0;
  const localPoints = node.type === "LINE" ? [{ x: 0, y: 0 }, { x: width, y: height }] : freehand ? node.vectorNetwork?.vertices : undefined;
  const transform = localPoints ? getNodeLocalMatrix(node) : undefined;
  return {
    id, name, kind: binding ? "arrow" : freehand ? "freehand" : link ? "link" :
      node.type === "POLYGON" && node.pointCount === 4 && node.name === "Diamond" ? "diamond" :
      kinds[node.type] ?? node.type.toLowerCase(),
    ...(link ? { url: link.href } : {}),
    parent: node.parentId && graph.getNode(node.parentId)?.type !== "CANVAS" ? node.parentId : null,
    x, y, width, height, rotation, visible, locked,
    bounds: getAxisAlignedWorldBounds(node, graph),
    ...(localPoints && transform ? { points_truncated: localPoints.length > MAX_SKETCH_POINTS, points: localPoints.slice(0, MAX_SKETCH_POINTS).map((p) => {
      const [x, y] = Matrix.mapPoints(transform, [p.x, p.y]);
      return { x, y };
    }) } : {}),
    ...(binding ? { start_binding: binding.start, end_binding: binding.end } : {}),
    ...(node.type === "TEXT" ? { text: node.text.slice(0, 2000) } : {}),
    ...(node.type === "GROUP" ? {} : { style: {
      stroke: node.type === "TEXT" && fill ? colorToHex(fill.color) : stroke ? colorToHex(stroke.color) : null,
      fill: node.type !== "TEXT" && fill ? colorToHex(fill.color) : null,
      stroke_width: stroke?.weight ?? node.strokeWeight,
      ...(stroke ? { stroke_pattern: dash === undefined ? "solid" : dash <= stroke.weight / 2 ? "dot" : "dash" } : {}),
      ...(pattern ? { fill_pattern: pattern } : {}),
      ...(binding && isArrowCap(cap) ? { arrow_cap: cap } : {}),
    } }),
  };
}

export function readDrawing(session: ProjectSession, args: DrawingArgs<"read_drawing">, pageId: string) {
  const { drawingRevision: revision } = session;
  const scope = createHash("sha256").update(JSON.stringify([pageId, args.ids ?? null, args.region ?? null]))
    .digest("base64url").slice(0, 16);
  const prefix = `${revision}:${scope}:`;
  const cursor = args.cursor?.startsWith(prefix) ? args.cursor.slice(prefix.length) : "";
  if (args.cursor !== undefined && !/^\d{1,6}$/.test(cursor))
    throw new HostError("stale_revision", "This canvas changed. Read it again without a cursor.");
  const nodes = drawingElements(session, pageId, args);
  const elements = [];
  let offset = cursor ? Number(cursor) : 0;
  let bytes = 0;
  while (offset < nodes.length && elements.length < args.limit) {
    const projected = element(nodes[offset], session.editor.graph);
    const size = Buffer.byteLength(JSON.stringify(projected));
    if (bytes + size > 192 * 1024) {
      if (!elements.length) throw new HostError("too_large", "A drawing element is too large to inspect.");
      break;
    }
    elements.push(projected);
    bytes += size;
    offset++;
  }
  const background = drawingPageBackground(session.editor.graph.getNode(pageId));
  return {
    revision, page: pageId, title: session.project.meta.get("title"), background: background ? colorToHex(background) : null, elements,
    nextCursor: offset < nodes.length ? prefix + offset : null,
  };
}
