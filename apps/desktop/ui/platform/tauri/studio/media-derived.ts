/** Derived media asset URL builder and bounded image fetcher (SL03, R5/R18). */
const PROJECT_ID_PATTERN = /^cp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH_PATTERN = /^[0-9a-f]{40}$/;
const DERIVED_FILES = new Set([
  'poster-v1.jpg',
  'sprite-v1.jpg',
  'sprite-v1.json',
  'peaks-v1.bin',
  'peaks-v1.png',
  'proxy-v1.mp4',
]);
const DERIVED_IMAGE_FILES = new Set(['poster-v1.jpg', 'peaks-v1.png']);
const MAX_DERIVED_IMAGE_BYTES = 8 * 1024 * 1024;

export type StudioDeriveRecipe = 'poster-v1' | 'sprite-v1' | 'peaks-v1' | 'proxy-v1';
export type StudioDeriveState = 'missing' | 'queued' | 'ready' | 'failed';
export type StudioDerivedFile =
  | 'poster-v1.jpg'
  | 'sprite-v1.jpg'
  | 'sprite-v1.json'
  | 'peaks-v1.bin'
  | 'peaks-v1.png'
  | 'proxy-v1.mp4';
export type StudioDerivedImageFile = 'poster-v1.jpg' | 'peaks-v1.png';

export interface StudioMediaDeriveEntry {
  readonly poster: StudioDeriveState;
  readonly sprite: StudioDeriveState;
  readonly peaks: StudioDeriveState;
  readonly proxy: StudioDeriveState;
}

export type StudioMediaDeriveStatusResult = Record<string, StudioMediaDeriveEntry>;

export interface StudioDerivedEvent {
  readonly projectId: string;
  readonly hash: string;
  readonly recipe: StudioDeriveRecipe;
  readonly state: Exclude<StudioDeriveState, 'missing'>;
}

export const STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES = 64;

/** Builds `exec-studio://<project>/derived/<hash>/<file>` for strictly allow-listed files only. */
export function studioMediaDerivedSource(
  projectId: string,
  hash: string,
  file: StudioDerivedFile,
): string | null {
  if (!PROJECT_ID_PATTERN.test(projectId) || !HASH_PATTERN.test(hash) || !DERIVED_FILES.has(file)) {
    return null;
  }
  return `exec-studio://${encodeURIComponent(projectId)}/derived/${hash}/${file}`;
}

export interface FetchDerivedImageArgs {
  readonly projectId: string;
  readonly hash: string;
  readonly file: StudioDerivedImageFile;
  readonly signal: AbortSignal;
}

/**
 * Fetches a small derived poster (`poster-v1.jpg`) or waveform (`peaks-v1.png`) via plain GET.
 * Never fetches video/audio bytes and enforces an 8 MiB upper bound before installing bytes.
 */
export async function fetchDerivedMediaImage(
  args: FetchDerivedImageArgs,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  if (!DERIVED_IMAGE_FILES.has(args.file)) {
    throw new Error('Derived media image file is not allowed.');
  }
  const url = studioMediaDerivedSource(args.projectId, args.hash, args.file);
  if (!url) throw new Error('Derived media reference is invalid.');
  args.signal.throwIfAborted();
  const response = await fetchImpl(url, {
    method: 'GET',
    cache: 'no-store',
    signal: args.signal,
  });
  if (response.status !== 200) throw new Error('Derived media image was refused.');
  const declaredLength = response.headers.get('Content-Length');
  if (declaredLength !== null) {
    const expected = Number(declaredLength);
    if (!Number.isSafeInteger(expected) || expected < 1 || expected > MAX_DERIVED_IMAGE_BYTES) {
      throw new Error('Derived media image length is invalid.');
    }
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  args.signal.throwIfAborted();
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_DERIVED_IMAGE_BYTES) {
    throw new Error('Derived media image size is invalid.');
  }
  return bytes;
}
