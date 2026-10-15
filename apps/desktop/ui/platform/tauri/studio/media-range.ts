/** S8 media hydration range driver (contracts 8.6, s8-media-hydration-ports.md 4.4). The only constructor and parser of range references. */
const RANGE_PROJECT_ID = /^cp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RANGE_HASH = /^[0-9a-f]{40}$/;
const RANGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const CONTENT_RANGE = /^bytes (\d+)-(\d+)\/(\d+)$/;
/** The native response cap (media_scheme.rs); the feature never asks for more. */
const RANGE_LIMIT = 8 * 1024 * 1024;

/**
 * The local range source for one registered image. The native handler requires `<hash>.<ext>`
 * (media_scheme.rs `reference`), so unlike the preview-only source the extension is part of it.
 */
export function studioMediaRangeSource(projectId: string, hash: string, ext: string): string | null {
  if (!RANGE_PROJECT_ID.test(projectId) || !RANGE_HASH.test(hash) || !RANGE_EXTENSIONS.has(ext)) return null;
  return `exec-studio://${encodeURIComponent(projectId)}/${hash}.${ext}`;
}

export interface MediaRangeArgs {
  readonly projectId: string;
  readonly hash: string;
  readonly ext: string;
  readonly start: number;
  readonly endInclusive: number;
  /** The ONE signal of the image task; it carries the remaining admission budget. */
  readonly signal: AbortSignal;
}

export interface MediaRange {
  readonly bytes: Uint8Array;
  readonly total: number;
}

/**
 * One exact range. Requires status 206, an exact `Content-Range` for the requested bytes, a
 * matching `Content-Length` and a body whose length equals the range. Any deviation throws and
 * the caller discards the image. The optional second parameter is the test seam for `fetch`.
 */
export async function mediaRangeFetch(
  args: MediaRangeArgs,
  fetchImpl: typeof fetch = fetch,
): Promise<MediaRange> {
  const { start, endInclusive, signal } = args;
  const length = endInclusive - start + 1;
  const source = studioMediaRangeSource(args.projectId, args.hash, args.ext);
  if (!source) throw new Error('Canvas image reference is invalid.');
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endInclusive) || start < 0 || length < 1 || length > RANGE_LIMIT) {
    throw new Error('Canvas image range is invalid.');
  }
  signal.throwIfAborted();
  const response = await fetchImpl(source, {
    method: 'GET',
    headers: { Range: `bytes=${start}-${endInclusive}` },
    cache: 'no-store',
    signal,
  });
  if (response.status !== 206) throw new Error('Canvas image range was refused.');
  const match = CONTENT_RANGE.exec(response.headers.get('Content-Range') ?? '');
  const total = match ? Number(match[3]) : NaN;
  if (!match || Number(match[1]) !== start || Number(match[2]) !== endInclusive || !Number.isSafeInteger(total) || endInclusive >= total) {
    throw new Error('Canvas image range does not match.');
  }
  if (Number(response.headers.get('Content-Length')) !== length) throw new Error('Canvas image range length does not match.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  signal.throwIfAborted();
  if (bytes.byteLength !== length) throw new Error('Canvas image range body does not match.');
  return { bytes, total };
}
