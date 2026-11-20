import type { SceneNode } from "@exec-studio/scene-graph";
import type { Origin } from "@exec-studio/sync";
import { assertPageEditable } from "../admission";
import { HostError } from "../errors";
import type { GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { planAudioPlacement } from "./generation-audio";
import { isOpen, placeholdersOf } from "./generation-state";
import {
  aspectSize,
  boundsOf,
  firstFree,
  flow,
  flowExtent,
  GAP,
  groupName,
  type Size,
} from "./placement-layout";

/** Contracts 13.4. Pure planning: nothing is mutated before the whole plan resolves. */
export const NEW_GROUP = "$group";
export type PlacementMode = "fill" | "version" | "group" | "near" | "refs" | "free";
export interface PlannedItem {
  /** An existing node that receives the image fill (a fill target). */
  existing?: string;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  parentId: string;
}
export interface PlacementPlan {
  pageId: string;
  mode: PlacementMode;
  target?: string;
  group?: { name: string; x: number; y: number };
  items: PlannedItem[];
}
const FILLABLE = ["FRAME", "RECTANGLE", "ELLIPSE", "POLYGON", "STAR", "VECTOR"];
/** Icon-sized glyph shapes are never an image well; filling one makes a stray 14px picture. */
const GLYPH_TYPES = ["VECTOR", "POLYGON", "STAR"];
const MIN_GLYPH_TARGET = 64;
const invalid = (message: string) => new HostError("invalid_arguments", message);

function pageOf(session: ProjectSession, node: SceneNode) {
  return session.editor.graph.closest(node.id, (item) => item.type === "CANVAS")?.id;
}
const isPage = (session: ProjectSession) => (id: string) =>
  session.editor.graph.getNode(id)?.type === "CANVAS";

/** Page and viewport belong to the originator: its own client, or its run's page. */
function basePage(session: ProjectSession, origin: Origin) {
  const exists = isPage(session);
  if (origin.runId) {
    const pageId = session.runs.get(origin.runId)?.pageId;
    if (!pageId) throw new HostError("not_found", "Canvas run does not exist.");
    return { pageId, ...session.viewports.snapshot(pageId, exists), fixed: true };
  }
  if (origin.clientId) {
    const view = session.client(origin.clientId).viewport;
    if (view && exists(view.pageId))
      return { ...view, fixed: true };
    return { pageId: session.editor.state.currentPageId, rect: undefined, obstacles: undefined, fixed: false };
  }
  const pageId = session.editor.state.currentPageId;
  return { pageId, ...session.viewports.snapshot(pageId, exists), fixed: false };
}

function claimed(session: ProjectSession, nodeId: string) {
  return [...session.project.generations.values()].some(
    (record) => isOpen(record.get("state")) && placeholdersOf(record).includes(nodeId),
  );
}

function versionNames(session: ProjectSession, node: SceneNode, count: number) {
  const stem = node.name.replace(/ v\d+$/, "");
  const pattern = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} v(\\d+)$`);
  let highest = 1;
  for (const sibling of session.editor.graph.getChildren(node.parentId ?? ""))
    highest = Math.max(
      highest,
      Number(pattern.exec(sibling.name.replace(" · generating", ""))?.[1] ?? 1),
    );
  return Array.from({ length: count }, (_, index) => `${stem} v${highest + 1 + index}`);
}

export function planPlacement(
  session: ProjectSession,
  origin: Origin,
  request: GenerationRequest,
): PlacementPlan {
  if ((request.kind ?? "image") !== "image") {
    return planAudioPlacement(session, origin, request);
  }
  const prompt = request.prompt ?? "";
  const graph = session.editor.graph;
  if (!prompt.trim()) throw invalid("Describe the image to generate.");
  if ([request.target, request.near, request.group, request.at].filter(Boolean).length > 1)
    throw invalid("Choose one placement target.");
  const lookup = (id: string) => {
    const node = graph.getNode(id);
    if (!node)
      throw new HostError("not_found", "Canvas placement target does not exist.");
    return node;
  };
  const target = request.target ? lookup(request.target) : undefined;
  const near = request.near ? lookup(request.near) : undefined;
  const group = request.group ? lookup(request.group) : undefined;
  const refs = request.refs.map(lookup);
  if (group && !["GROUP", "FRAME"].includes(group.type))
    throw invalid("Choose a group or frame to place into.");
  if (target) {
    if (!FILLABLE.includes(target.type))
      throw invalid("This layer cannot receive a generated image.");
    if (
      GLYPH_TYPES.includes(target.type) &&
      Math.min(target.width, target.height) < MIN_GLYPH_TARGET
    )
      throw invalid("This layer is icon-sized. Target a Rectangle or Frame image well.");
    if (target.type !== "FRAME" && target.childIds.length)
      throw invalid("A layer with children cannot receive a generated image.");
    if (!target.fills.some((fill) => fill.type === "IMAGE") && claimed(session, target.id))
      throw new HostError("busy", "This layer is already generating an image.");
  }
  const base = basePage(session, origin);
  const anchor = target ?? near ?? group;
  const anchorPage = anchor ? pageOf(session, anchor) : undefined;
  if (anchor && !anchorPage) throw invalid("Canvas placement target is invalid.");
  if (anchorPage && base.fixed && anchorPage !== base.pageId)
    throw invalid("Canvas placement target is on another page.");
  const pageId = anchorPage ?? base.pageId;
  const rect =
    anchorPage && !base.fixed
      ? origin.clientId
        ? undefined
        : session.viewports.recent(pageId, isPage(session))
      : base.rect;
  if (refs.some((node) => pageOf(session, node) !== pageId))
    throw invalid("Reference images must be on the same page.");
  assertPageEditable(session, pageId);
  session.reservations.check(origin.actor, { page: pageId });
  const aspect = aspectSize(request.params?.aspect_ratio);
  if (!aspect) throw invalid("Image aspect ratio is invalid.");
  const words = prompt.split(/\s+/).filter(Boolean).slice(0, 4).join(" ");
  const sizes = (size: Size) => Array.from({ length: request.count }, () => size);
  const item = (spot: { x: number; y: number }, size: Size, parentId: string, name = `${words}`) => ({
    name, width: size.width, height: size.height, x: spot.x, y: spot.y, parentId,
  });

  if (target) {
    const filled = target.fills.some((fill) => fill.type === "IMAGE");
    const size = { width: target.width, height: target.height };
    const parentId = target.parentId ?? pageId;
    const spots = flow(sizes(size), target.x + target.width + GAP, target.y);
    const first = filled ? 0 : 1;
    const names = versionNames(session, target, request.count - first);
    const items: PlannedItem[] = [];
    for (let index = 0; index < request.count; index++) {
      if (index === 0 && !filled)
        items.push({ ...item(target, size, parentId, target.name), existing: target.id });
      else items.push(item(spots[index - first] ?? spots[0], size, parentId, names[index - first]));
    }
    return { pageId, mode: filled ? "version" : "fill", target: filled ? undefined : target.id, items };
  }
  if (group) {
    const children = graph.getChildren(group.id);
    const right = children.reduce((max, child) => Math.max(max, child.x + child.width), 0);
    const top = children.length ? Math.min(...children.map((child) => child.y)) : 0;
    const spots = flow(sizes(aspect), children.length ? right + GAP : 0, top);
    return { pageId, mode: "group", items: spots.map((spot) => item(spot, aspect, group.id)) };
  }
  if (near) {
    const spots = flow(sizes(aspect), near.x + near.width + GAP, near.y);
    return {
      pageId,
      mode: "near",
      items: spots.map((spot) => item(spot, aspect, near.parentId ?? pageId)),
    };
  }
  if (refs.length >= 2) {
    const boxes = refs.map((node) => boundsOf(graph, node));
    const right = Math.max(...boxes.map((box) => box.x + box.width));
    const top = Math.min(...boxes.map((box) => box.y));
    const common = refs.every((node) => node.parentId === refs[0].parentId) ? refs[0].parentId : undefined;
    const parent = common && common !== pageId ? common : pageId;
    const offset = parent === pageId ? { x: 0, y: 0 } : graph.getAbsolutePosition(parent);
    const spots = flow(sizes(aspect), right + GAP - offset.x, top - offset.y);
    return { pageId, mode: "refs", items: spots.map((spot) => item(spot, aspect, parent)) };
  }
  const extent = flowExtent(sizes(aspect));
  // An explicit point is the row's leading top-left; omitted keeps the viewport-centred rule.
  const candidate = request.at
    ? { x: request.at.x, y: request.at.y }
    : rect
    ? { x: rect.x + (rect.width - extent.width) / 2, y: rect.y + (rect.height - extent.height) / 2 }
    : { x: 0, y: 0 };
  const spot = firstFree(graph, pageId, candidate, extent, request.at?.x ?? rect?.x ?? 0, base.obstacles);
  const local = flow(sizes(aspect), 0, 0);
  return {
    pageId,
    mode: "free",
    group: { name: groupName(prompt), x: spot.x, y: spot.y },
    items: local.map((place) => item(place, aspect, NEW_GROUP)),
  };
}
