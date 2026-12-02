/** Dynamic loopback API endpoint resolution for Voice Input Host in OSS mode. */

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { processLogger } from '../logging/index.js';

export const DEFAULT_VOICE_API_BASE_URL = 'http://127.0.0.1:8080';
const MAX_ENDPOINT_BYTES = 1024;
const LOOPBACK_ENDPOINT_RE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/;
const log = processLogger().child({ component: 'voice-oss-endpoint' });

function parseValidatedLoopbackUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  const match = LOOPBACK_ENDPOINT_RE.exec(trimmed);
  if (!match?.[1]) return null;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  try {
    const u = new URL(trimmed);
    const cleanPath = u.pathname === '/' || u.pathname === '';
    if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username || u.password || !cleanPath || u.search || u.hash) {
      return null;
    }
    return `http://127.0.0.1:${port}`;
  } catch {
    return null;
  }
}

export function resolveVoiceApiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.EXEC_API_BASE_URL?.trim();
  if (explicit) return explicit;
  const endpointPath = env.EXEC_OSS_API_ENDPOINT_FILE?.trim();
  if (!endpointPath) return DEFAULT_VOICE_API_BASE_URL;

  try {
    const stat = lstatSync(endpointPath);
    const isPosix = process.platform !== 'win32';
    const currentUid = typeof process.geteuid === 'function' ? process.geteuid() : null;
    const untrustedMeta = stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > MAX_ENDPOINT_BYTES
      || (isPosix && (stat.mode & 0o077) !== 0) || (isPosix && currentUid !== null && stat.uid !== currentUid);
    if (untrustedMeta) {
      log.warn('ignored untrusted oss endpoint file', { reason: 'metadata_invalid' });
      return DEFAULT_VOICE_API_BASE_URL;
    }
    const fd = openSync(endpointPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let rawText = '';
    try {
      const opened = fstatSync(fd);
      const untrustedFd = opened.isSymbolicLink() || !opened.isFile() || opened.size <= 0 || opened.size > MAX_ENDPOINT_BYTES
        || opened.ino !== stat.ino || opened.dev !== stat.dev || (isPosix && (opened.mode & 0o077) !== 0);
      if (untrustedFd) {
        log.warn('ignored untrusted oss endpoint file', { reason: 'descriptor_mismatch' });
        return DEFAULT_VOICE_API_BASE_URL;
      }
      const buffer = Buffer.allocUnsafe(opened.size);
      rawText = buffer.subarray(0, readSync(fd, buffer, 0, opened.size, 0)).toString('utf8');
    } finally {
      closeSync(fd);
    }
    const parsed: unknown = JSON.parse(rawText);
    if (typeof parsed !== 'object' || parsed === null) {
      log.warn('ignored untrusted oss endpoint file', { reason: 'invalid_json' });
      return DEFAULT_VOICE_API_BASE_URL;
    }
    const r = parsed as Record<string, unknown>;
    const validMeta = typeof r.url === 'string' && typeof r.pid === 'number' && Number.isInteger(r.pid) && r.pid > 0
      && typeof r.epoch === 'number' && Number.isInteger(r.epoch) && r.epoch >= 0;
    if (!validMeta) {
      log.warn('ignored untrusted oss endpoint file', { reason: 'invalid_schema' });
      return DEFAULT_VOICE_API_BASE_URL;
    }
    const validated = parseValidatedLoopbackUrl(r.url as string);
    if (!validated) {
      log.warn('ignored untrusted oss endpoint file', { reason: 'invalid_url' });
      return DEFAULT_VOICE_API_BASE_URL;
    }
    return validated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      log.warn('ignored untrusted oss endpoint file', { reason: 'read_failed' });
    }
    return DEFAULT_VOICE_API_BASE_URL;
  }
}
