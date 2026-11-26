import type { Route } from '@playwright/test';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MOTION_PATH = /^(cp_[a-f0-9-]{36})\/motion\/([0-9a-f]{40})\.html$/;
const MAX_MOTION_BYTES = 128 * 1024;
const MEDIA_PATH = /^([^/]+)\/([0-9a-f]{40})\.(png|jpg|jpeg|webp|gif)$/;

function parseU64(text: string): bigint | undefined {
  if (!/^\+?\d+$/.test(text)) return;
  const value = BigInt(text);
  return value <= 18_446_744_073_709_551_615n ? value : undefined;
}

/** Mirrors media_scheme/ranges.rs: first range only, invalid ranges use the default response. */
function parseRange(header: string | undefined, size: number): [number, number] | undefined {
  if (!header?.startsWith('bytes=') || size === 0) return;
  const spec = header.slice(6).split(',')[0]!.trim();
  const dash = spec.indexOf('-');
  if (dash < 0) return;
  const startText = spec.slice(0, dash);
  const endText = spec.slice(dash + 1);
  const last = BigInt(size - 1);
  let start: bigint;
  let end: bigint;
  if (!startText) {
    const count = parseU64(endText);
    if (count === undefined || count === 0n) return;
    start = count > BigInt(size) ? 0n : BigInt(size) - count;
    end = last;
  } else {
    const parsedStart = parseU64(startText);
    const parsedEnd = endText ? parseU64(endText) : last;
    if (parsedStart === undefined || parsedEnd === undefined) return;
    start = parsedStart;
    end = parsedEnd < last ? parsedEnd : last;
  }
  if (start > end || start >= BigInt(size)) return;
  return [Number(start), Math.min(Number(end), Number(start) + MAX_RESPONSE_BYTES - 1)];
}

export async function serveStudioMedia(route: Route, host: PlaywrightTauriHost, path: string): Promise<void> {
  const motion = MOTION_PATH.exec(path);
  if (motion && route.request().method() === 'GET') {
    const [, projectId, hash] = motion;
    const bytes = await host.studio.resolveMediaBytes(projectId!, hash!, 'html');
    if (!bytes || bytes.length < 1 || bytes.length > MAX_MOTION_BYTES) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    await route.fulfill({ status: 200, body: bytes, headers: {
      'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(bytes.length),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    } });
    return;
  }
  const match = MEDIA_PATH.exec(path);
  if (!match) { await route.fulfill({ status: 403, body: '' }); return; }
  if (route.request().method() !== 'GET') {
    await route.fulfill({ status: 405, body: '' }); return;
  }
  const [, projectId, hash, ext] = match;
  const bytes = await host.studio.resolveMediaBytes(projectId!, hash!, ext!);
  if (!bytes) { await route.fulfill({ status: 404, body: '' }); return; }
  const range = parseRange(route.request().headers()['range'], bytes.length);
  const [start, end] = range ?? [0, Math.min(bytes.length - 1, MAX_RESPONSE_BYTES - 1)];
  const partial = Boolean(range) || bytes.length > MAX_RESPONSE_BYTES;
  const body = bytes.subarray(start, end + 1);
  const headers: Record<string, string> = {
    'Content-Type': `image/${ext === 'jpg' ? 'jpeg' : ext}`,
    'Content-Length': String(body.length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
  };
  if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${bytes.length}`;
  await route.fulfill({ status: partial ? 206 : 200, headers, body });
}
