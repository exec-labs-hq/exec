import * as v from 'valibot';
import { PAGE_FILE } from './files';
import {
  MEDIA_EXTENSIONS,
  maxBytesForMediaKind,
  mediaKindForExt,
  mediaRelativePath,
} from './media';

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(128));
const orderKey = v.pipe(v.string(), v.minLength(1));
const name = v.pipe(v.string(), v.minLength(1), v.maxLength(256));
const record = v.record(v.string(), v.unknown());
const nonNegInt = v.pipe(v.number(), v.integer(), v.minValue(0));
const mediaSchema = v.pipe(
  v.object({
    kind: v.optional(v.picklist(['image', 'video', 'audio'])),
    hash: v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/)),
    ext: v.picklist(MEDIA_EXTENSIONS),
    mime: v.string(),
    bytes: nonNegInt,
    width: v.optional(nonNegInt),
    height: v.optional(nonNegInt),
    source: v.picklist(['imported', 'generated', 'derived']),
    durationMs: v.optional(nonNegInt),
    fps: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0.0001))),
    hasAudio: v.optional(v.boolean()),
    codec: v.optional(name),
    rotation: v.optional(v.picklist([0, 90, 180, 270])),
    vfr: v.optional(v.boolean()),
    bitrateKbps: v.optional(nonNegInt),
  }),
  v.check((media) => {
    const kind = media.kind ?? 'image';
    if (mediaKindForExt(media.ext) !== kind) return false;
    if (media.bytes > maxBytesForMediaKind(kind)) return false;
    if (kind === 'audio') {
      return (media.width === undefined || media.width === 0) &&
        (media.height === undefined || media.height === 0);
    }
    return typeof media.width === 'number' && media.width >= 1 &&
      typeof media.height === 'number' && media.height >= 1;
  }, 'Invalid project media record'),
);
const manifestSchema = v.looseObject({
  schema: v.picklist([1, 2, 3]),
  presentation: v.optional(v.literal('sketch')),
  id: v.pipe(v.string(), v.regex(/^cp_[a-f0-9-]+$/)),
  title: name,
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  engine: v.literal('exec-studio@1'),
  root: id,
  pages: v.pipe(v.array(v.object({ id, name, file: v.pipe(v.string(), v.regex(PAGE_FILE)) })), v.minLength(1), v.maxLength(1_000)),
  variables: v.object({ collections: v.array(record), variables: v.array(record) }),
  settings: record,
  media: v.array(mediaSchema),
  timeline: v.optional(record),
});
export type Manifest = v.InferOutput<typeof manifestSchema>;

export function parseManifest(text: string): Manifest {
  const manifest = v.parse(manifestSchema, JSON.parse(text));
  if (manifest.schema === 2 ? manifest.presentation !== 'sketch' || manifest.pages.length !== 1
    : manifest.presentation !== undefined) throw new Error('Invalid project presentation');
  const ids = new Set([manifest.root]);
  const files = new Set<string>();
  for (const page of manifest.pages) {
    if (ids.has(page.id) || files.has(page.file)) throw new Error('Duplicate project page');
    ids.add(page.id);
    files.add(page.file);
  }
  const hashes = new Set<string>();
  for (const media of manifest.media) {
    mediaRelativePath(media.hash, media.ext);
    if (hashes.has(media.hash)) throw new Error('Duplicate project media');
    hashes.add(media.hash);
  }
  return manifest;
}

export function jsonRecord(text: string): Record<string, unknown> {
  return v.parse(record, JSON.parse(text));
}

export function requiredString(value: unknown): string {
  return v.parse(id, value);
}

export function requiredOrderKey(value: unknown): string {
  return v.parse(orderKey, value);
}

export function timelineRecordUsesMotion3D(timeline: unknown): boolean {
  if (!timeline || typeof timeline !== 'object' || !('clips' in timeline)) return false;
  const { clips } = timeline;
  if (!Array.isArray(clips)) return false;
  return clips.some((clip) => {
    if (!clip || typeof clip !== 'object' || !('type' in clip) || clip.type !== 'motion' || !('source' in clip)) {
      return false;
    }
    const { source } = clip;
    return Boolean(source) && typeof source === 'object' && 'ext' in source && source.ext === 'motion3d';
  });
}
