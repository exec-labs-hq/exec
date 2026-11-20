import * as v from 'valibot';
import { PAGE_FILE } from './files';
import { mediaRelativePath } from './media';

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(128));
const orderKey = v.pipe(v.string(), v.minLength(1));
const name = v.pipe(v.string(), v.minLength(1), v.maxLength(256));
const record = v.record(v.string(), v.unknown());
const mediaSchema = v.object({ hash: v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/)),
  ext: v.picklist(['png', 'jpg', 'jpeg', 'webp', 'gif']), mime: v.string(),
  bytes: v.pipe(v.number(), v.integer(), v.minValue(0)),
  width: v.pipe(v.number(), v.integer(), v.minValue(1)),
  height: v.pipe(v.number(), v.integer(), v.minValue(1)), source: v.picklist(['imported', 'generated']) });
const manifestSchema = v.object({
  schema: v.picklist([1, 2]), presentation: v.optional(v.literal('sketch')),
  id: v.pipe(v.string(), v.regex(/^cp_[a-f0-9-]+$/)),
  title: name, createdAt: v.pipe(v.string(), v.isoTimestamp()), engine: v.literal('exec-studio@1'), root: id,
  pages: v.pipe(v.array(v.object({ id, name, file: v.pipe(v.string(), v.regex(PAGE_FILE)) })), v.minLength(1), v.maxLength(1_000)),
  variables: v.object({ collections: v.array(record), variables: v.array(record) }),
  settings: record, media: v.array(mediaSchema),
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
    ids.add(page.id); files.add(page.file);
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
