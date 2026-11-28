/** Motion `.html` fragment URL builder, bounded <=128 KiB fetcher, and exact-byte cache (SL12, R5/R18). */
const PROJECT_ID_PATTERN = /^cp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH_PATTERN = /^[0-9a-f]{40}$/;
const utf8Encoder = new TextEncoder();

export const MAX_MOTION_BLOB_BYTES = 131_072;
export const DEFAULT_MOTION_CACHE_MAX_BYTES = 2 * 1024 * 1024;

export function studioMotionBlobSource(
  projectId: string,
  hash: string,
  ext: 'html' | 'motion3d' = 'html',
): string | null {
  if (
    !PROJECT_ID_PATTERN.test(projectId)
    || !HASH_PATTERN.test(hash)
    || (ext !== 'html' && ext !== 'motion3d')
  ) {
    return null;
  }
  return `exec-studio://${encodeURIComponent(projectId)}/motion/${hash}.${ext}`;
}

export function studioMotionFontSource(projectId: string, hash: string): string | null {
  if (!PROJECT_ID_PATTERN.test(projectId) || !HASH_PATTERN.test(hash)) {
    return null;
  }
  return `exec-studio://${encodeURIComponent(projectId)}/font/${hash}.woff2`;
}

export function studioMotion3dModelSource(projectId: string, hash: string): string | null {
  if (!PROJECT_ID_PATTERN.test(projectId) || !HASH_PATTERN.test(hash)) {
    return null;
  }
  return `exec-studio://${encodeURIComponent(projectId)}/model/${hash}.glb`;
}

export function studioMotion3dBridgeSource(projectId: string): string | null {
  if (!PROJECT_ID_PATTERN.test(projectId)) {
    return null;
  }
  return `exec-studio://${encodeURIComponent(projectId)}/runtime/motion3d-v1/motion3d-host-bridge.js`;
}

export interface FetchMotionBlobArgs {
  readonly projectId: string;
  readonly hash: string;
  readonly ext?: 'html' | 'motion3d';
  readonly signal: AbortSignal;
}

const BUSY_RETRY_DELAYS_MS = [120, 360, 900] as const;

function waitForMotionRetry(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    function finish() {
      signal.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    }
    const timer = setTimeout(finish, delay);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function fetchMotionBlobHtml(
  args: FetchMotionBlobArgs,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = studioMotionBlobSource(args.projectId, args.hash, args.ext ?? 'html');
  if (!url) throw new Error('Motion fragment reference is invalid.');
  const { signal } = args;
  const request: RequestInit = { method: 'GET', cache: 'no-store', signal };
  signal.throwIfAborted();
  let response = await fetchImpl(url, request);
  signal.throwIfAborted();
  for (const delay of BUSY_RETRY_DELAYS_MS) {
    if (response.status !== 503) break;
    await waitForMotionRetry(delay, signal);
    signal.throwIfAborted();
    response = await fetchImpl(url, request);
    signal.throwIfAborted();
  }
  if (response.status !== 200) throw new Error('Motion fragment could not be loaded.');
  const declared = response.headers.get('Content-Length');
  if (declared !== null) {
    const expected = Number(declared);
    if (!Number.isSafeInteger(expected) || expected < 1 || expected > MAX_MOTION_BLOB_BYTES) {
      throw new Error('Motion fragment length exceeds 128 KiB limit.');
    }
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  args.signal.throwIfAborted();
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_MOTION_BLOB_BYTES) {
    throw new Error('Motion fragment size exceeds 128 KiB limit.');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export class BoundedMotionHtmlCache {
  private readonly entries = new Map<string, { html: string; bytes: number }>();
  private bytesUsed = 0;
  private epochValue = 0;

  constructor(private readonly maxBytes: number = DEFAULT_MOTION_CACHE_MAX_BYTES) {}

  get totalBytes(): number {
    return this.bytesUsed;
  }

  get epoch(): number {
    return this.epochValue;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): string | undefined {
    const found = this.entries.get(key);
    if (!found) return undefined;
    this.entries.delete(key);
    this.entries.set(key, found);
    return found.html;
  }

  set(key: string, html: string, expectedEpoch?: number): boolean {
    if (expectedEpoch !== undefined && expectedEpoch !== this.epochValue) {
      return false;
    }
    const byteLength = utf8Encoder.encode(html).byteLength;
    if (byteLength > MAX_MOTION_BLOB_BYTES || byteLength > this.maxBytes) {
      return false;
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.bytesUsed -= existing.bytes;
      this.entries.delete(key);
    }
    while (this.bytesUsed + byteLength > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.entries.get(oldestKey);
      if (evicted) this.bytesUsed -= evicted.bytes;
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { html, bytes: byteLength });
    this.bytesUsed += byteLength;
    return true;
  }

  clear(): void {
    this.epochValue += 1;
    this.entries.clear();
    this.bytesUsed = 0;
  }
}
