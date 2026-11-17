import * as Y from "yjs";
import { computeImageHash, type SceneNode } from "@exec-studio/scene-graph";
import { mediaRelativePath } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { createOrigin, transact } from "@exec-studio/sync";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { assertPageEditable } from "../admission";
import {
  MAX_HOST_IMAGE_CACHE_BYTES,
  MAX_MEDIA_FILE_BYTES,
  MAX_MEDIA_PIXELS,
} from "../media-limits";

export function forEachNodeImageHash(
  node: SceneNode,
  visit: (hash: string) => void,
) {
  for (const fill of node.fills) if (fill.imageHash) visit(fill.imageHash);
  for (const stroke of node.strokes)
    if (stroke.imageHash) visit(stroke.imageHash);
  for (const fill of node.textDecorationFills ?? [])
    if (fill.imageHash) visit(fill.imageHash);
  for (const path of node.fillGeometry ?? [])
    for (const fill of path.fills ?? [])
      if (fill.imageHash) visit(fill.imageHash);
  for (const path of node.strokeGeometry ?? [])
    for (const fill of path.fills ?? [])
      if (fill.imageHash) visit(fill.imageHash);
}

/** Evicts unreferenced image buffers once the host's in-memory cache passes its byte budget. */
export function pruneHostImageCache(
  session: ProjectSession,
  keepHash?: string,
) {
  const images = session.editor.graph.images;
  let total = 0;
  for (const bytes of images.values()) total += bytes.byteLength;
  if (total <= MAX_HOST_IMAGE_CACHE_BYTES) return;
  const referenced = new Set<string>();
  if (keepHash) referenced.add(keepHash);
  for (const node of session.editor.graph.nodes.values())
    forEachNodeImageHash(node, (hash) => referenced.add(hash));
  for (const [hash, bytes] of images) {
    if (total <= MAX_HOST_IMAGE_CACHE_BYTES) break;
    if (referenced.has(hash)) continue;
    images.delete(hash);
    total -= bytes.byteLength;
  }
}

export async function registerMedia(
  session: ProjectSession,
  args: Record<string, unknown>,
) {
  const hash = args.hash as string,
    ext = args.ext as string;
  const bytes = await readBytes(
    session.dir,
    mediaRelativePath(hash, ext),
    MAX_MEDIA_FILE_BYTES,
  );
  if (!bytes || bytes.length !== args.bytes || computeImageHash(bytes) !== hash)
    throw new HostError(
      "invalid_arguments",
      "Canvas image does not match its content.",
    );
  session.assertLive();
  const record = Object.fromEntries(
    Object.entries(args).filter(([key]) => key !== "projectId"),
  );
  const existing = session.project.media.get(hash);
  if (
    existing &&
    (existing.get("ext") !== ext || existing.get("bytes") !== bytes.length)
  )
    throw new HostError("conflict", "Canvas image metadata does not match.");
  if (!existing)
    transact(
      session.project,
      createOrigin({ actor: "system:media", label: "Register image" }),
      () => session.project.media.set(hash, new Y.Map(Object.entries(record))),
    );
  session.editor.graph.images.set(hash, bytes);
  pruneHostImageCache(session, hash);
  return {};
}
export async function loadMedia(session: ProjectSession) {
  const required = new Set<string>();
  for (const node of session.editor.graph.nodes.values())
    forEachNodeImageHash(node, (hash) => required.add(hash));
  for (const hash of required) {
    if (session.editor.graph.images.has(hash)) continue;
    const record = session.project.media.get(hash);
    if (!record) continue;
    const bytes = await readBytes(
      session.dir,
      mediaRelativePath(hash, String(record.get("ext"))),
      MAX_MEDIA_FILE_BYTES,
      true,
    );
    if (bytes && computeImageHash(bytes) === hash)
      session.editor.graph.images.set(hash, bytes);
  }
  pruneHostImageCache(session);
}
export async function missingMedia(session: ProjectSession) {
  const hashes: string[] = [];
  for (const [hash, record] of session.project.media) {
    const bytes = await readBytes(
      session.dir,
      mediaRelativePath(hash, String(record.get("ext"))),
      MAX_MEDIA_FILE_BYTES,
      true,
    );
    if (!bytes || computeImageHash(bytes) !== hash) hashes.push(hash);
  }
  return { hashes };
}
export function imageFill(hash: string): SceneNode["fills"] {
  return [
    {
      type: "IMAGE",
      imageHash: hash,
      imageScaleMode: "FILL",
      color: { r: 1, g: 1, b: 1, a: 1 },
      opacity: 1,
      visible: true,
    },
  ];
}
export function placeMedia(
  session: ProjectSession,
  args: {
    clientId: string;
    actor: string;
    hashes: string[];
    at?: { x: number; y: number };
  },
) {
  const origin = session.person(args.clientId, args.actor);
  const media = args.hashes.map((hash) => {
    const record = session.project.media.get(hash);
    if (!record) throw new HostError("not_found", "Canvas image is missing.");
    const nativeWidth = Number(record.get("width"));
    const nativeHeight = Number(record.get("height"));
    if (
      !Number.isFinite(nativeWidth) ||
      !Number.isFinite(nativeHeight) ||
      nativeWidth <= 0 ||
      nativeHeight <= 0 ||
      nativeWidth * nativeHeight > MAX_MEDIA_PIXELS
    )
      throw new HostError(
        "invalid_arguments",
        "Canvas image dimensions are invalid.",
      );
    const scale = Math.min(1, 1024 / Math.max(nativeWidth, nativeHeight));
    return { record, width: nativeWidth * scale, height: nativeHeight * scale };
  });
  const viewport = session.client(args.clientId).viewport;
  const pageId = viewport?.pageId ?? session.editor.state.currentPageId;
  assertPageEditable(session, pageId);
  session.reservations.check(origin.actor, { page: pageId });
  const rowWidth =
    media.reduce((total, item) => total + item.width, 0) +
    (media.length - 1) * 24;
  const rowHeight = Math.max(...media.map((item) => item.height));
  let x =
    args.at?.x ??
    (viewport ? viewport.rect.x + (viewport.rect.width - rowWidth) / 2 : 0);
  const y =
    args.at?.y ??
    (viewport ? viewport.rect.y + (viewport.rect.height - rowHeight) / 2 : 0);
  const nodeIds: string[] = [];
  session.personHistory.boundary(args.clientId, () =>
    session.binding.transact({ ...origin, label: "Place images" }, () => {
      for (const { record, width, height } of media) {
        nodeIds.push(
          session.editor.graph.createNode("RECTANGLE", pageId, {
            name: "Image",
            width,
            height,
            x,
            y,
            fills: imageFill(String(record.get("hash"))),
          }).id,
        );
        x += width + 24;
      }
    }),
  );
  return { nodeIds };
}
