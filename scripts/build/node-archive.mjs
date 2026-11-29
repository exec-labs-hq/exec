import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

export const PINNED_NODE_VERSION = '22.23.5';
export const MAX_NODE_ARCHIVE_BYTES = 128 * 1024 * 1024;
const RM_OPTS = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };

export async function sha256File(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`Expected regular file: ${pathname}`);
  }
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(pathname)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest('hex') };
}

export function ustarHeader(relPath, size, mode, typeflag) {
  const hdr = Buffer.alloc(512);
  const oct = (v, n) => `${v.toString(8).padStart(n, '0')}\x00`;
  let name = relPath;
  let prefix = '';
  if (Buffer.byteLength(name) > 100) {
    const split = name.lastIndexOf('/', 155);
    if (split <= 0) throw new Error(`Archive path exceeds ustar limit: ${relPath}`);
    prefix = name.slice(0, split);
    name = name.slice(split + 1);
  }
  if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) {
    throw new Error(`Path too long: ${relPath}`);
  }
  hdr.write(name, 0, 100, 'utf8');
  hdr.fill(0x20, 148, 156);
  const fields = [
    [100, oct(mode, 7), 8],
    [108, oct(0, 7), 8],
    [116, oct(0, 7), 8],
    [124, oct(size, 11), 12],
    [136, oct(0, 11), 12],
    [156, typeflag, 1],
    [257, 'ustar\x0000', 8],
    [329, oct(0, 7), 8],
    [337, oct(0, 7), 8],
  ];
  for (const [off, val, len] of fields) hdr.write(val, off, len, 'ascii');
  if (prefix) hdr.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  hdr.write(`${sum.toString(8).padStart(6, '0')}\x00 `, 148, 8, 'ascii');
  return hdr;
}

export async function extractTarGzEntry(tarGzPath, wantedEntry, destinationPath) {
  await mkdir(path.dirname(destinationPath), { recursive: true });
  const tmpPath = `${destinationPath}.${process.pid}.${randomUUID()}.extract`;
  const nul = (b) => b.subarray(0, b.indexOf(0) === -1 ? b.length : b.indexOf(0)).toString('utf8');
  let handle = null;
  let pending = Buffer.alloc(0);
  let state = 'hdr';
  let rem = 0;
  let found = false;
  try {
    for await (const chunk of createReadStream(tarGzPath).pipe(createGunzip())) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length > 0 && !found) {
        if (state === 'hdr') {
          if (pending.length < 512) break;
          const h = pending.subarray(0, 512);
          pending = pending.subarray(512);
          if (h.every((b) => b === 0)) continue;
          const pfx = nul(h.subarray(345, 500));
          const nm = nul(h.subarray(0, 100));
          const size = Number.parseInt(nul(h.subarray(124, 136)).trim() || '0', 8);
          const entry = (pfx ? `${pfx}/${nm}` : nm).replace(/^\.\//u, '');
          if ((h[156] === 0 || h[156] === 48) && entry === wantedEntry) {
            handle = await open(tmpPath, 'w', 0o755);
            rem = size;
            state = 'cp';
          } else {
            rem = size + ((512 - (size % 512)) % 512);
            state = 'skip';
          }
        } else {
          const n = Math.min(pending.length, rem);
          if (state === 'cp' && n > 0) await handle.write(pending.subarray(0, n));
          pending = pending.subarray(n);
          rem -= n;
          if (rem === 0) {
            if (state === 'cp') {
              await handle.close();
              handle = null;
              found = true;
            } else {
              state = 'hdr';
            }
          }
        }
      }
      if (found) break;
    }
    if (!found) throw new Error(`Entry ${wantedEntry} not found in ${tarGzPath}`);
    await chmod(tmpPath, 0o755);
    await rename(tmpPath, destinationPath);
  } catch (err) {
    if (handle) await handle.close();
    await rm(tmpPath, RM_OPTS);
    throw err;
  }
}

export async function downloadVerifiedArchive(url, destinationPath, expectedSha256, {
  fetchImpl = fetch,
  timeoutMs = 120_000,
  maxBytes = MAX_NODE_ARCHIVE_BYTES,
  label = path.basename(destinationPath),
} = {}) {
  await mkdir(path.dirname(destinationPath), { recursive: true });
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok || !res.body) {
    throw new Error(`Node download failed with status ${res.status}`);
  }
  const tmpTar = `${destinationPath}.${process.pid}.${randomUUID()}.dl`;
  const hash = createHash('sha256');
  let totalBytes = 0;
  try {
    await pipeline(
      res.body,
      new Transform({
        transform(chunk, _enc, cb) {
          const buf = Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxBytes) {
            cb(new Error(`Node archive exceeds maximum size (${maxBytes} bytes) for ${label}`));
            return;
          }
          hash.update(buf);
          cb(null, buf);
        },
      }),
      createWriteStream(tmpTar, { mode: 0o644 }),
    );
    if (hash.digest('hex') !== expectedSha256) {
      throw new Error(`Pinned Node SHA-256 mismatch for ${label}`);
    }
    await rename(tmpTar, destinationPath);
  } catch (err) {
    await rm(tmpTar, RM_OPTS);
    throw err;
  }
}
