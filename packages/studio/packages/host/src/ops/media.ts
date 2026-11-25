import * as Y from "yjs";
import {
  computeImageHash,
  type ImageScaleMode,
  type SceneNode,
} from "@exec-studio/scene-graph";
import { mediaRelativePath, type MediaKind } from "@exec-studio/project";
import { readBytes, statFile } from "@exec-studio/project/files";
import { createOrigin, transact } from "@exec-studio/sync";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import {
  MAX_HOST_IMAGE_CACHE_BYTES,
  MAX_MEDIA_FILE_BYTES,
  maxMediaBytesForKind,
} from "../media-limits";

export { placeMedia } from "./media-place";

export function mediaKindOf(record: Y.Map<unknown> | undefined): MediaKind {
  const kind = record?.get("kind");
  if (kind === "video" || kind === "audio") return kind;
  return "image";
}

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
  const hash = args.hash as string;
  const ext = args.ext as string;
  const kind: MediaKind =
    args.kind === "video" || args.kind === "audio" ? args.kind : "image";
  const expectedBytes = args.bytes as number;
  const relative = mediaRelativePath(hash, ext);

  let imageBytes: Uint8Array | undefined;
  if (kind === "image") {
    const bytes = await readBytes(session.dir, relative, MAX_MEDIA_FILE_BYTES);
    if (!bytes || bytes.length !== expectedBytes || computeImageHash(bytes) !== hash)
      throw new HostError(
        "invalid_arguments",
        "Canvas image does not match its content.",
      );
    imageBytes = bytes;
  } else {
    // Video and audio bytes never enter JS heap or editor.graph.images (R5/R18).
    const stat = await statFile(session.dir, relative, true);
    if (!stat || stat.size !== expectedBytes || stat.size > maxMediaBytesForKind(kind))
      throw new HostError(
        "invalid_arguments",
        "Canvas media does not match its content.",
      );
  }

  session.assertLive();
  const record = Object.fromEntries(
    Object.entries(args).filter(
      ([key, value]) => key !== "projectId" && value !== undefined,
    ),
  );
  const existing = session.project.media.get(hash);
  if (
    existing &&
    (existing.get("ext") !== ext ||
      existing.get("bytes") !== expectedBytes ||
      mediaKindOf(existing) !== kind)
  )
    throw new HostError("conflict", "Canvas image metadata does not match.");
  if (!existing)
    transact(
      session.project,
      createOrigin({ actor: "system:media", label: "Register media" }),
      () => session.project.media.set(hash, new Y.Map(Object.entries(record))),
    );
  if (imageBytes) {
    session.editor.graph.images.set(hash, imageBytes);
    pruneHostImageCache(session, hash);
  }
  return {};
}

export async function loadMedia(session: ProjectSession) {
  const required = new Set<string>();
  for (const node of session.editor.graph.nodes.values())
    forEachNodeImageHash(node, (hash) => required.add(hash));
  for (const hash of required) {
    if (session.editor.graph.images.has(hash)) continue;
    const record = session.project.media.get(hash);
    if (!record || mediaKindOf(record) !== "image") continue;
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
    const ext = String(record.get("ext"));
    if (mediaKindOf(record) !== "image") {
      const stat = await statFile(session.dir, mediaRelativePath(hash, ext), true).catch(
        () => undefined,
      );
      if (!stat || stat.size !== record.get("bytes")) hashes.push(hash);
      continue;
    }
    const bytes = await readBytes(
      session.dir,
      mediaRelativePath(hash, ext),
      MAX_MEDIA_FILE_BYTES,
      true,
    );
    if (!bytes || computeImageHash(bytes) !== hash) hashes.push(hash);
  }
  return { hashes };
}

export function imageFill(
  hash: string,
  imageScaleMode: ImageScaleMode = "FILL",
): SceneNode["fills"] {
  return [
    {
      type: "IMAGE",
      imageHash: hash,
      imageScaleMode,
      color: { r: 1, g: 1, b: 1, a: 1 },
      opacity: 1,
      visible: true,
    },
  ];
}
