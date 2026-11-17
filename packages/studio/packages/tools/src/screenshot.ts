import {
  computeContentBounds,
  headlessRenderNodes,
} from "@exec-studio/core/io/formats/raster";
import { findPageId } from "@exec-studio/core/io/subgraph";
import type { SceneGraph } from "@exec-studio/scene-graph";
export async function screenshot(
  graph: SceneGraph,
  options: {
    nodeId?: string;
    pageId?: string;
    maxSide?: number;
    scale?: number;
  },
) {
  const pageId =
    options.pageId ??
    (options.nodeId
      ? findPageId(graph, options.nodeId)
      : graph.getPages()[0]?.id);
  const page = pageId ? graph.getNode(pageId) : undefined;
  if (!page || page.type !== "CANVAS")
    throw new Error("Canvas page does not exist");
  const ids = options.nodeId ? [options.nodeId] : page.childIds;
  if (ids.some((id) => !graph.getNode(id) || findPageId(graph, id) !== pageId))
    throw new Error("Canvas node does not exist on this page");
  const bounds = computeContentBounds(graph, ids);
  if (!bounds || bounds.maxX <= bounds.minX || bounds.maxY <= bounds.minY)
    throw new Error("Canvas has no visible content");
  let scale =
    options.scale ??
    Math.min(
      1,
      (options.maxSide ?? 2048) /
        Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY),
    );
  let width = Math.ceil((bounds.maxX - bounds.minX) * scale),
    height = Math.ceil((bounds.maxY - bounds.minY) * scale);
  if (
    !Number.isFinite(scale) ||
    scale <= 0 ||
    scale > 4 ||
    Math.max(width, height) > 16384
  )
    throw new Error("Canvas image is too large");
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = await headlessRenderNodes(graph, pageId!, ids, {
      scale,
      format: "PNG",
    });
    if (!bytes || bytes.length > 100 * 1024 * 1024)
      throw new Error("Canvas image is too large");
    const png = Buffer.from(bytes).toString("base64");
    if (options.scale !== undefined || png.length <= 640 * 1024)
      return { png, width, height };
    scale *= Math.sqrt((640 * 1024) / png.length) * 0.9;
    width = Math.ceil((bounds.maxX - bounds.minX) * scale);
    height = Math.ceil((bounds.maxY - bounds.minY) * scale);
  }
  throw new Error("Canvas screenshot is too large");
}
