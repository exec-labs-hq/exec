import {
  formatHostDisplayPath,
  isRemoteHostId,
  toVirtualRemotePath,
} from '../../../entities/ssh-host/public.js';

const SCP_GIT_URL_RE = /^[a-zA-Z0-9._-]+@([a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\]):(?!\/)([a-zA-Z0-9._/-]+?)\/?$/;

/**
 * Validates HTTPS, ssh://, and SCP-style (git@github.com:org/repo.git) Git URLs.
 */
export function validRepositoryUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;

  const scpMatch = SCP_GIT_URL_RE.exec(trimmed);
  if (scpMatch) {
    const repoPath = scpMatch[2] ?? '';
    const segments = repoPath.split('/').filter(Boolean);
    if (segments.length === 0 || segments.some((part) => part === '.' || part === '..')) {
      return false;
    }
    return true;
  }

  try {
    const url = new URL(trimmed);
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.some((part) => part === '.' || part === '..')) return false;
    if (url.protocol === 'https:') {
      return Boolean(url.hostname) && segments.length >= 2;
    }
    if (url.protocol === 'ssh:') {
      return Boolean(url.hostname) && segments.length >= 1;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Formats a local or virtual SSH path for user-facing text inputs while
 * converting remote host paths back into virtual paths when submitting.
 */
export function toHostTargetPath(hostId: string, inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed) return '';
  if (!isRemoteHostId(hostId)) return trimmed;
  return toVirtualRemotePath(hostId, formatHostDisplayPath(trimmed));
}

export function isCancelledReason(reason: unknown): boolean {
  if (reason instanceof Error) return reason.name === 'cancelled' || /cancel/i.test(reason.message);
  if (typeof reason === 'string') return /cancel/i.test(reason);
  if (typeof reason === 'object' && reason !== null) {
    const code = 'code' in reason && typeof reason.code === 'string' ? reason.code : '';
    const message = 'message' in reason && typeof reason.message === 'string' ? reason.message : '';
    return /cancel/i.test(code) || /cancel/i.test(message);
  }
  return false;
}
