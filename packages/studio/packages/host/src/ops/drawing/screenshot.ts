import { computeContentBounds, headlessRenderNodes } from "@exec-studio/core/io/formats/raster";
import { findPageId } from "@exec-studio/core/io/subgraph";
import { drawingPageBackground } from "@exec-studio/core/sketch";
import type { Rect } from "@exec-studio/scene-graph/primitives";
import { HostError } from "../../errors";
import type { ProjectSession } from "../../session";
import { loadMedia } from "../media";
import { resolveDrawingPage } from "./dispatch";

export interface ScreenshotArgs {
  nodeId?: string;
  nodeIds?: string[];
  pageId?: string;
  region?: Rect;
  maxSide?: number;
  scale?: number;
  actor?: string;
  runId?: string;
}

export async function renderDrawingScreenshot(session: ProjectSession, args: ScreenshotArgs) {
  const graph = session.editor.graph;
  if ((args.nodeId !== undefined && args.nodeIds !== undefined) ||
    (args.runId && !args.actor)) throw new HostError("invalid_arguments", "Canvas screenshot target is invalid.");
  const requested = args.nodeId ? [args.nodeId] : args.nodeIds;
  const inferredPage = requested?.length ? findPageId(graph, requested[0]) ?? undefined : undefined;
  const pageId = resolveDrawingPage(session, args.pageId ?? inferredPage, args.actor, args.runId);
  if (requested?.some(id => findPageId(graph, id) !== pageId))
    throw new HostError("not_found", "Canvas node does not exist on this page.");
  const page = graph.getNode(pageId)!;
  const wanted = new Set(requested);
  // Select roots in document order, retaining whole containers without drawing their children twice.
  const ids = !requested ? page.childIds : (() => {
    const result: string[] = [];
    const pending = [...page.childIds].reverse();
    while (pending.length) {
      const node = graph.getNode(pending.pop()!)!;
      if (wanted.has(node.id)) result.push(node.id);
      else for (let i = node.childIds.length - 1; i >= 0; i--) pending.push(node.childIds[i]);
    }
    return result;
  })();
  const region = args.region;
  const includePageBackground = !requested;
  const bounds = region ? {
    minX: region.x, minY: region.y, maxX: region.x + region.width, maxY: region.y + region.height,
  } : computeContentBounds(graph, ids);
  if (!bounds || (!ids.length && !(region && drawingPageBackground(page))))
    throw new HostError("not_found", "The canvas has no visible elements.");
  const w = bounds.maxX - bounds.minX;
  const h = bounds.maxY - bounds.minY;
  if (w <= 0 || h <= 0) throw new HostError("not_found", "The canvas has no visible elements.");
  const revision = session.drawingRevision;
  let scale = args.scale ?? Math.min(1, (args.maxSide ?? 2048) / Math.max(w, h));
  if (Math.max(w, h) * scale > 16384)
    throw new HostError("too_large", "The canvas image is too large.");
  await loadMedia(session);
  for (let attempt = 0; attempt < 5; attempt++) {
    session.assertLive();
    const bytes = await headlessRenderNodes(graph, pageId, ids, { scale, region, includePageBackground });
    session.assertLive();
    if (!bytes) throw new HostError("unavailable", "The canvas image could not render.");
    const maxBytes = args.scale === undefined ? 480 * 1024 : 100 * 1024 * 1024;
    if (bytes.byteLength <= maxBytes) return {
      png: Buffer.from(bytes).toString("base64"), width: Math.ceil(w * scale), height: Math.ceil(h * scale),
      // Native PNG save validates its existing exact three fields.
      ...(args.scale === undefined ? { revision } : {}),
    };
    if (args.scale !== undefined) break;
    scale *= Math.sqrt(maxBytes / bytes.byteLength) * 0.9;
  }
  throw new HostError("too_large", "The canvas image is too large. Try a smaller region.");
}
