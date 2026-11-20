import * as v from "valibot";
import {
  AUDIO_EXTENSIONS,
  MEDIA_EXTENSIONS,
  VIDEO_EXTENSIONS,
  mediaKindForExt,
} from "@exec-studio/project";
import {
  MAX_MEDIA_DIMENSION,
  MAX_MEDIA_PIXELS,
  MAX_VIDEO_FILE_BYTES,
  maxMediaBytesForKind,
} from "./media-limits";
import { hash, id, positive, text } from "./schema";

const nonNegInt = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(Number.MAX_SAFE_INTEGER),
);
const mediaBytes = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(MAX_VIDEO_FILE_BYTES),
);
const mediaDimension = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(MAX_MEDIA_DIMENSION),
);

export const mediaKind = v.picklist(["image", "video", "audio"]);
export const mediaExt = v.picklist(MEDIA_EXTENSIONS);
export const mediaSource = v.picklist(["imported", "generated", "derived"]);
export const mediaRotation = v.picklist([0, 90, 180, 270]);

export const mediaRegisterArgs = v.pipe(
  v.strictObject({
    projectId: id,
    kind: v.optional(mediaKind),
    hash,
    ext: mediaExt,
    mime: text,
    bytes: mediaBytes,
    width: v.optional(mediaDimension),
    height: v.optional(mediaDimension),
    source: mediaSource,
    durationMs: v.optional(nonNegInt),
    fps: v.optional(positive),
    hasAudio: v.optional(v.boolean()),
    codec: v.optional(text),
    rotation: v.optional(mediaRotation),
    vfr: v.optional(v.boolean()),
    bitrateKbps: v.optional(nonNegInt),
  }),
  v.check((value) => {
    const kind = value.kind ?? "image";
    if (mediaKindForExt(value.ext) !== kind) return false;
    if (value.bytes > maxMediaBytesForKind(kind)) return false;
    if (kind === "audio") {
      return (
        (value.width === undefined || value.width === 0) &&
        (value.height === undefined || value.height === 0)
      );
    }
    if (
      typeof value.width !== "number" ||
      typeof value.height !== "number" ||
      value.width < 1 ||
      value.height < 1
    ) {
      return false;
    }
    return kind !== "image" || value.width * value.height <= MAX_MEDIA_PIXELS;
  }, "Canvas media metadata is invalid."),
);

const pendingNodeMediaSchema = v.strictObject({
  kind: v.picklist(["video", "audio"]),
  pending: v.literal(true),
  width: v.optional(mediaDimension),
  height: v.optional(mediaDimension),
});

const readyNodeMediaSchema = v.pipe(
  v.strictObject({
    kind: v.picklist(["video", "audio"]),
    hash,
    ext: v.picklist([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS]),
    durationMs: v.optional(nonNegInt),
    trimOutMs: v.optional(nonNegInt),
    fadeOutMs: v.optional(nonNegInt),
    fps: v.optional(positive),
    hasAudio: v.optional(v.boolean()),
    width: v.optional(mediaDimension),
    height: v.optional(mediaDimension),
    pending: v.optional(v.literal(false)),
  }),
  v.check((value) => mediaKindForExt(value.ext) === value.kind),
);

export const nodeMediaSchema = v.union([
  pendingNodeMediaSchema,
  readyNodeMediaSchema,
]);
