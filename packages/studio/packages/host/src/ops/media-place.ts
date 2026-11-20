import type * as Y from "yjs";
import {
  derivedFillKey,
  type Fill,
  type NodeMedia,
} from "@exec-studio/scene-graph";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { assertPageEditable } from "../admission";
import { MAX_MEDIA_DIMENSION, MAX_MEDIA_PIXELS } from "../media-limits";
import { imageFill, mediaKindOf } from "./media";

export const AUDIO_NODE_WIDTH = 480;
export const AUDIO_NODE_HEIGHT = 96;

function mediaPlaceholderFill(): Fill {
  return {
    type: "SOLID",
    color: { r: 0.1, g: 0.1, b: 0.12, a: 1 },
    opacity: 1,
    visible: true,
  };
}

interface PlacedItem {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly fills: Fill[];
  readonly media: NodeMedia | null;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function buildPlacedItem(hash: string, record: Y.Map<unknown>): PlacedItem {
  const kind = mediaKindOf(record);
  const ext = String(record.get("ext"));
  if (kind === "audio") {
    const durationMs = optionalFiniteNumber(record.get("durationMs"));
    const hasAudio = typeof record.get("hasAudio") === "boolean" ? (record.get("hasAudio") as boolean) : true;
    const media: NodeMedia = {
      kind: "audio",
      hash,
      ext,
      ...(durationMs !== undefined ? { durationMs } : {}),
      hasAudio,
      width: AUDIO_NODE_WIDTH,
      height: AUDIO_NODE_HEIGHT,
    };
    return {
      name: "Audio",
      width: AUDIO_NODE_WIDTH,
      height: AUDIO_NODE_HEIGHT,
      fills: [mediaPlaceholderFill(), ...imageFill(derivedFillKey(hash, "audio"), "FIT")],
      media,
    };
  }
  const nativeWidth = Number(record.get("width"));
  const nativeHeight = Number(record.get("height"));
  const invalidDims =
    !Number.isFinite(nativeWidth) ||
    !Number.isFinite(nativeHeight) ||
    nativeWidth <= 0 ||
    nativeHeight <= 0 ||
    nativeWidth > MAX_MEDIA_DIMENSION ||
    nativeHeight > MAX_MEDIA_DIMENSION ||
    (kind === "image" && nativeWidth * nativeHeight > MAX_MEDIA_PIXELS);
  if (invalidDims) {
    throw new HostError("invalid_arguments", "Canvas image dimensions are invalid.");
  }
  const scale = Math.min(1, 1024 / Math.max(nativeWidth, nativeHeight));
  const width = nativeWidth * scale;
  const height = nativeHeight * scale;
  if (kind === "video") {
    const durationMs = optionalFiniteNumber(record.get("durationMs"));
    const fps = optionalFiniteNumber(record.get("fps"));
    const hasAudio = typeof record.get("hasAudio") === "boolean" ? (record.get("hasAudio") as boolean) : undefined;
    const media: NodeMedia = {
      kind: "video",
      hash,
      ext,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(fps !== undefined ? { fps } : {}),
      ...(hasAudio !== undefined ? { hasAudio } : {}),
      width: nativeWidth,
      height: nativeHeight,
    };
    return {
      name: "Video",
      width,
      height,
      fills: [mediaPlaceholderFill(), ...imageFill(derivedFillKey(hash, "video"))],
      media,
    };
  }
  return {
    name: "Image",
    width,
    height,
    fills: imageFill(hash),
    media: null,
  };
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
  const items = args.hashes.map((hash) => {
    const record = session.project.media.get(hash);
    if (!record) throw new HostError("not_found", "Canvas image is missing.");
    return buildPlacedItem(hash, record);
  });
  const viewport = session.client(args.clientId).viewport;
  const pageId = viewport?.pageId ?? session.editor.state.currentPageId;
  assertPageEditable(session, pageId);
  session.reservations.check(origin.actor, { page: pageId });
  const rowWidth =
    items.reduce((total, item) => total + item.width, 0) +
    (items.length - 1) * 24;
  const rowHeight = Math.max(...items.map((item) => item.height));
  let x =
    args.at?.x ??
    (viewport ? viewport.rect.x + (viewport.rect.width - rowWidth) / 2 : 0);
  const y =
    args.at?.y ??
    (viewport ? viewport.rect.y + (viewport.rect.height - rowHeight) / 2 : 0);
  const nodeIds: string[] = [];
  session.personHistory.boundary(args.clientId, () =>
    session.binding.transact({ ...origin, label: "Place images" }, () => {
      for (const item of items) {
        nodeIds.push(
          session.editor.graph.createNode("RECTANGLE", pageId, {
            name: item.name,
            width: item.width,
            height: item.height,
            x,
            y,
            fills: item.fills,
            ...(item.media ? { media: item.media } : {}),
          }).id,
        );
        x += item.width + 24;
      }
    }),
  );
  return { nodeIds };
}
