import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode, Vector } from "@exec-studio/scene-graph";
import { readPluginData, withoutPluginData } from "@exec-studio/scene-graph/plugin-data/field";
import { OPEN_PENCIL_PLUGIN_DATA } from "@exec-studio/scene-graph/plugin-data/fields";
import { colorToFill } from "@exec-studio/scene-graph/color";
import {
  roughSketchPoints, sketchBindingPatch, sketchBindings, sketchBindingTarget, sketchLine, sketchPath,
  sketchStylePatch, DEFAULT_SKETCH_STYLE,
  drawingLink, drawingLinkPatch, drawingStrokePluginData, parseDrawingLink,
} from "@exec-studio/core/sketch";
import { HostError } from "../../errors";
import type { DrawingOperation } from "./schema";

const types = {
  rectangle: "RECTANGLE", ellipse: "ELLIPSE", line: "LINE",
  arrow: "LINE", freehand: "VECTOR", text: "TEXT", diamond: "POLYGON", link: "FRAME",
} as const;

const malformed = () => new HostError("invalid_arguments", "The drawing element has incompatible fields.");
type ShapeOp = Extract<DrawingOperation, { op: "create" | "update" }>;
type Resolve = (id: string) => SceneNode;

function freehandResize(node: SceneNode, width: number | undefined, height: number | undefined) {
  if (!node.vectorNetwork || (width === undefined && height === undefined)) return {};
  const sx = width !== undefined && node.width ? width / node.width : 1;
  const sy = height !== undefined && node.height ? height / node.height : 1;
  const scale = (p: Vector) => ({ ...p, x: p.x * sx, y: p.y * sy });
  return { strokeGeometry: [], vectorNetwork: {
    ...node.vectorNetwork, vertices: node.vectorNetwork.vertices.map(scale),
    segments: node.vectorNetwork.segments.map((segment) => ({
      ...segment, tangentStart: scale(segment.tangentStart), tangentEnd: scale(segment.tangentEnd),
    })),
  } };
}

export function changeShape(node: SceneNode, op: ShapeOp, resolve: Resolve) {
  const isArrow = op.op === "create" ? op.kind === "arrow" : !!sketchBindings(node);
  const { x, y, width, height, points, start_binding, end_binding, text, rotation } = op;
  const bound = start_binding !== undefined || end_binding !== undefined;
  if ((text !== undefined && node.type !== "TEXT") || (bound && !isArrow)) throw malformed();
  if ((op.style?.roughness !== undefined && (node.type !== "VECTOR" || !points)) ||
      (op.style?.arrow_cap !== undefined && !isArrow) ||
      (op.style?.fill_pattern !== undefined && (!op.style.fill || ["LINE", "VECTOR", "TEXT"].includes(node.type))))
    throw malformed();
  const old = sketchBindings(node);
  if (op.op === "update" && (x !== undefined || y !== undefined || width !== undefined || points || rotation !== undefined) &&
      (old?.start && start_binding !== null || old?.end && end_binding !== null))
    throw new HostError("invalid_arguments", "Detach the arrow endpoints before changing its geometry.");
  if (op.style?.fill && (node.type === "LINE" || node.type === "VECTOR")) throw malformed();
  if (points && (x !== undefined || y !== undefined || width !== undefined || height !== undefined || rotation !== undefined))
    throw malformed();
  if (node.type === "LINE" && (height !== undefined || (points && points.length !== 2)))
    throw malformed();
  if (node.type === "GROUP" && (op.style || points || width !== undefined || height !== undefined))
    throw malformed();
  const patch: Partial<SceneNode> = {
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(rotation !== undefined ? { rotation } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(node.type === "TEXT" && (width !== undefined || height !== undefined)
      ? { textAutoResize: height !== undefined ? "NONE" : "HEIGHT" } as const : {}),
  };
  if (node.type === "VECTOR") {
    if (!points && op.op === "create") throw malformed();
    if (points && op.op === "update" && !readPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.drawingStroke) &&
      (node.name !== "Stroke" || node.vectorNetwork?.regions.length !== 0)) throw malformed();
    Object.assign(patch, points
      ? { ...sketchPath(roughSketchPoints(points, op.style?.roughness)), rotation: 0, flipX: false, flipY: false, strokeGeometry: [],
          pluginData: drawingStrokePluginData(node.pluginData) }
      : freehandResize(node, width, height));
  } else if (node.type === "LINE" && points) {
    Object.assign(patch, { ...sketchLine(points[0], points[1]), flipX: false, flipY: false });
  } else if (points) {
    throw malformed();
  }
  if (isArrow && (op.op === "create" || bound)) {
    const binding = (key: string | null | undefined, prior?: string | null) => {
      if (key === null) return null;
      if (key === undefined) return prior ?? null;
      const target = resolve(key);
      if (!sketchBindingTarget(target)) throw malformed();
      return target.id;
    };
    const start = binding(start_binding, old?.start);
    const end = binding(end_binding, old?.end);
    if (start && start === end) throw malformed();
    Object.assign(patch, sketchBindingPatch(node, { start, end }, old ? node.strokeCap : undefined));
  }
  const style = op.style ? {
    stroke: op.style.stroke, fill: op.style.fill, strokeWidth: op.style.stroke_width,
    strokePattern: op.style.stroke_pattern, fillPattern: op.style.fill_pattern, arrowCap: op.style.arrow_cap,
  } : undefined;
  if (node.type === "VECTOR" && (style?.strokeWidth !== undefined || style?.strokePattern !== undefined))
    patch.strokeGeometry = [];
  const resolved = op.op === "create" ? { ...DEFAULT_SKETCH_STYLE,
    ...Object.fromEntries(Object.entries(style ?? {}).filter(([, value]) => value !== undefined)) } : style;
  if (resolved) Object.assign(patch, sketchStylePatch({ ...node, ...patch }, resolved));
  if (op.url !== undefined) {
    if (node.type !== "FRAME" || op.op === "create" && op.kind !== "link") throw malformed();
    if (op.url === null) patch.pluginData = withoutPluginData(node.pluginData, [OPEN_PENCIL_PLUGIN_DATA.drawingLink]);
    else {
      const link = parseDrawingLink(op.url);
      if (!link) throw new HostError("invalid_arguments", "Use an HTTP or HTTPS link without credentials.");
      Object.assign(patch, drawingLinkPatch(node, link));
    }
  }
  return patch;
}

export function createShape(editor: Editor, op: Extract<ShapeOp, { op: "create" }>, resolve: Resolve, parentId: string) {
  const type = types[op.kind];
  if (op.kind === "link" && !op.url) throw malformed();
  const line = type === "LINE";
  const name = op.kind === "freehand" ? "Stroke" : op.kind[0].toUpperCase() + op.kind.slice(1);
  if (!editor.acceptsChildren(parentId)) throw new HostError("invalid_arguments", "This layer cannot hold a drawing.");
  const link = op.kind === "link";
  const id = editor.createShape(type, 0, 0, line ? 100 : link ? 264 : 160, line ? 0 : link ? 72 : 96, parentId, name);
  const node = editor.graph.getNode(id)!;
  editor.updateNode(id, {
    ...(type === "TEXT" && op.width === undefined && op.height === undefined ? { textAutoResize: "WIDTH_AND_HEIGHT" } : {}),
    ...(op.kind === "diamond" ? { pointCount: 4 } : {}),
    ...(link ? { cornerRadius: 10 } : {}),
    ...(op.kind === "arrow" || op.kind === "freehand" ? { layoutPositioning: "ABSOLUTE" } : {}),
    ...changeShape(node, op, resolve),
  });
  const url = link && drawingLink(editor.graph.getNode(id)!);
  if (url) {
    const title = editor.createShape("TEXT", 14, 12, 236, 22, id, "Website");
    editor.updateNode(title, { text: url.hostname, textAutoResize: "NONE", fontSize: 15, fills: [colorToFill("#64748b")] });
  }
  return id;
}
