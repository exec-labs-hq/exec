import { studioMediaDerivedSource } from '../../../../platform/tauri/studio/media.js';
import { BoundedByteCache } from '../../runtime/bounded-byte-cache.js';
import type { SpriteSheetMeta } from '../model/derive-math.js';
import { PEAKS_CACHE_MAX_BYTES, SPRITE_CACHE_MAX_BYTES } from '../model/layout.js';

export interface ImageBitmapLike {
  readonly width: number;
  readonly height: number;
  close?: () => void;
}

export interface SpriteCacheEntry {
  readonly bitmap: ImageBitmapLike;
  readonly meta: SpriteSheetMeta;
  readonly closed?: boolean;
}

interface StoredSpriteRecord extends Omit<SpriteCacheEntry, 'meta'> {
  meta: SpriteSheetMeta;
  readonly byteLength: number;
  closed: boolean;
}

const MAX_SPRITE_JSON_BYTES = 64 * 1024;
const MAX_SPRITE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PEAKS_BIN_BYTES = 2 * 1024 * 1024;

function bitmapByteWeight(bitmap: ImageBitmapLike): number {
  return Math.max(1, Math.floor(bitmap.width)) * Math.max(1, Math.floor(bitmap.height)) * 4;
}

export class TimelineSpriteCache {
  private readonly cache: BoundedByteCache<string, StoredSpriteRecord>;
  private readonly inflight = new Map<string, Promise<SpriteCacheEntry | null>>();
  private currentBytes = 0;
  private generation = 0;

  constructor(private readonly maxBytes = SPRITE_CACHE_MAX_BYTES) {
    this.cache = new BoundedByteCache<string, StoredSpriteRecord>({
      maxEntries: 512,
      maxWeight: maxBytes,
      weight: (record) => record.byteLength,
      dispose: (record) => {
        record.closed = true;
        this.currentBytes = Math.max(0, this.currentBytes - record.byteLength);
        record.bitmap.close?.();
      },
    });
  }

  get totalBytes(): number {
    return this.currentBytes;
  }

  get(key: string): SpriteCacheEntry | undefined {
    return this.cache.get(key);
  }

  set(key: string, entry: SpriteCacheEntry): boolean {
    const byteLength = bitmapByteWeight(entry.bitmap);
    if (!Number.isSafeInteger(byteLength) || byteLength <= 0 || byteLength > this.maxBytes) {
      this.cache.delete(key);
      entry.bitmap.close?.();
      return false;
    }
    const prev = this.cache.peek(key);
    if (prev && prev.bitmap === entry.bitmap && !prev.closed) {
      prev.meta = entry.meta;
      this.cache.get(key);
      return true;
    }
    const stored = this.cache.set(key, { bitmap: entry.bitmap, meta: entry.meta, byteLength, closed: false });
    if (stored) this.currentBytes += byteLength;
    else entry.bitmap.close?.();
    return stored;
  }

  delete(key: string): boolean {
    return this.cache.delete(key);
  }

  clear(): void {
    this.generation += 1;
    this.inflight.clear();
    this.cache.clear();
    this.currentBytes = 0;
  }

  load(projectId: string, hash: string, mediaKind: 'video' | 'image', fetchImpl: typeof fetch = fetch): Promise<SpriteCacheEntry | null> {
    const key = `${projectId}:${mediaKind}:${hash}`;
    const hit = this.get(key);
    if (hit && !hit.closed && hit.bitmap.width > 0) return Promise.resolve(hit);
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const gen = this.generation;
    const task = fetchAndDecodeSprite(projectId, hash, mediaKind, fetchImpl)
      .then((loaded) => {
        if (!loaded) return null;
        if (this.generation !== gen) {
          loaded.bitmap.close?.();
          return null;
        }
        return this.set(key, loaded) ? (this.get(key) ?? null) : null;
      })
      .catch(() => null)
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, task);
    return task;
  }
}

async function fetchAndDecodeSprite(
  projectId: string,
  hash: string,
  mediaKind: 'video' | 'image',
  fetchImpl: typeof fetch,
): Promise<SpriteCacheEntry | null> {
  if (typeof createImageBitmap !== 'function') return null;
  const imgUrl = studioMediaDerivedSource(projectId, hash, mediaKind === 'image' ? 'poster-v1.jpg' : 'sprite-v1.jpg');
  if (!imgUrl) return null;
  let meta: SpriteSheetMeta | null = null;
  if (mediaKind === 'video') {
    const jsonUrl = studioMediaDerivedSource(projectId, hash, 'sprite-v1.json');
    if (!jsonUrl) return null;
    const mRes = await fetchImpl(jsonUrl, { method: 'GET', cache: 'no-store' });
    if (mRes.status !== 200) return null;
    const raw = await mRes.text();
    if (raw.length === 0 || raw.length > MAX_SPRITE_JSON_BYTES) return null;
    const parsed = JSON.parse(raw) as Partial<SpriteSheetMeta>;
    if (!parsed.count || !parsed.tileW || !parsed.tileH || !parsed.stepMs) return null;
    meta = { count: parsed.count, tileW: parsed.tileW, tileH: parsed.tileH, stepMs: parsed.stepMs };
  }
  const iRes = await fetchImpl(imgUrl, { method: 'GET', cache: 'no-store' });
  if (iRes.status !== 200) return null;
  const bytes = await iRes.arrayBuffer();
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_SPRITE_IMAGE_BYTES) return null;
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  const resolvedMeta = meta ?? { count: 1, tileW: Math.max(1, bitmap.width), tileH: Math.max(1, bitmap.height), stepMs: 1000 };
  return { bitmap, meta: resolvedMeta };
}

export class TimelinePeaksCache {
  private readonly cache = new BoundedByteCache<string, Uint8Array>({
    maxEntries: 256,
    maxWeight: PEAKS_CACHE_MAX_BYTES,
    weight: (buf) => buf.byteLength,
  });
  private readonly inflight = new Map<string, Promise<Uint8Array | null>>();
  private generation = 0;

  get(key: string): Uint8Array | undefined {
    return this.cache.get(key);
  }

  set(key: string, peaks: Uint8Array): boolean {
    return this.cache.set(key, peaks);
  }

  clear(): void {
    this.generation += 1;
    this.inflight.clear();
    this.cache.clear();
  }

  load(projectId: string, hash: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array | null> {
    const key = `${projectId}:${hash}`;
    const hit = this.get(key);
    if (hit) return Promise.resolve(hit);
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const url = studioMediaDerivedSource(projectId, hash, 'peaks-v1.bin');
    if (!url) return Promise.resolve(null);
    const gen = this.generation;
    const task = fetchImpl(url, { method: 'GET', cache: 'no-store' })
      .then(async (res) => {
        if (res.status !== 200) return null;
        const ab = await res.arrayBuffer();
        if (this.generation !== gen || ab.byteLength < 1 || ab.byteLength > MAX_PEAKS_BIN_BYTES) return null;
        const arr = new Uint8Array(ab);
        this.cache.set(key, arr);
        return arr;
      })
      .catch(() => null)
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, task);
    return task;
  }
}

export const sharedSpriteCache = new TimelineSpriteCache();
export const sharedPeaksCache = new TimelinePeaksCache();
