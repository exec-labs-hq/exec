import { isServiceError } from '../../../platform/tauri/client.js';
import type {
  SshAuthMethod,
  SshConfigHostEntry,
  SshHostProbeInput,
  SshHostSummary,
} from '../../../entities/ssh-host/public.js';

export type SshHostEntryMode = 'manual' | 'ssh_config';

export interface SshHostFormDraft {
  mode: SshHostEntryMode;
  sshConfigAlias: string;
  label: string;
  hostname: string;
  username: string;
  port: string;
  authMethod: SshAuthMethod;
  identityFile: string;
}

export interface ValidatedSshHostDraft extends SshHostProbeInput {
  label: string;
  port: number;
}

export type SshHostValidationResult =
  | { ok: true; value: ValidatedSshHostDraft }
  | { ok: false; error: string };

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_OR_CONTROL_RE = /[\s\u0000-\u001f\u007f]/;

export function createInitialSshHostDraft(initialHost?: SshHostSummary | null): SshHostFormDraft {
  if (initialHost) {
    const usesAlias = Boolean(initialHost.sshConfigAlias) || initialHost.authMethod === 'ssh_config';
    return {
      mode: usesAlias ? 'ssh_config' : 'manual',
      sshConfigAlias: initialHost.sshConfigAlias ?? '',
      label: initialHost.label,
      hostname: initialHost.hostname,
      username: initialHost.username,
      port: String(initialHost.port || 22),
      authMethod: initialHost.authMethod,
      identityFile: initialHost.identityFile ?? '',
    };
  }
  return {
    mode: 'manual',
    sshConfigAlias: '',
    label: '',
    hostname: '',
    username: '',
    port: '22',
    authMethod: 'agent',
    identityFile: '',
  };
}

export function parseHostEndpointInput(raw: string): {
  username?: string;
  hostname: string;
  port?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('-')) {
    return { hostname: trimmed };
  }

  let remainder = trimmed;
  let username: string | undefined;
  const atIndex = remainder.indexOf('@');
  if (atIndex > 0) {
    const candidateUser = remainder.slice(0, atIndex);
    if (!candidateUser.includes('[') && !candidateUser.includes(':')) {
      username = candidateUser;
      remainder = remainder.slice(atIndex + 1);
    }
  }

  if (remainder.startsWith('[')) {
    const closeBracket = remainder.indexOf(']');
    if (closeBracket > 1) {
      const ipv6Host = remainder.slice(1, closeBracket);
      const after = remainder.slice(closeBracket + 1);
      if (after.startsWith(':') && /^\d+$/.test(after.slice(1))) {
        return { username, hostname: ipv6Host, port: after.slice(1) };
      }
      return { username, hostname: ipv6Host };
    }
  }

  const firstColon = remainder.indexOf(':');
  const lastColon = remainder.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const hostPart = remainder.slice(0, firstColon);
    const portPart = remainder.slice(firstColon + 1);
    if (/^\d+$/.test(portPart)) {
      return { username, hostname: hostPart, port: portPart };
    }
  }

  return { username, hostname: remainder };
}

export function prefillFromSshConfigEntry(
  entry: SshConfigHostEntry,
  current?: Partial<SshHostFormDraft>,
): SshHostFormDraft {
  const currentLabel = current?.label?.trim() ?? '';
  return {
    mode: 'ssh_config',
    sshConfigAlias: entry.alias,
    label: currentLabel || entry.alias,
    hostname: entry.hostname || entry.alias,
    username: entry.username?.trim() ?? '',
    port: entry.port ? String(entry.port) : '22',
    authMethod: 'ssh_config',
    identityFile: entry.identityFile?.trim() ?? '',
  };
}

export function formatSshEndpoint(username: string, hostname: string, port: number): string {
  const formattedHost = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
  const userPrefix = username ? `${username}@` : '';
  return port !== 22 ? `${userPrefix}${formattedHost}:${port}` : `${userPrefix}${formattedHost}`;
}

function isAllowedSshIdentityPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) return false;
  return normalized.startsWith('~/.ssh/') || normalized.includes('/.ssh/');
}

export function validateSshHostDraft(draft: SshHostFormDraft): SshHostValidationResult {
  if (
    CONTROL_CHAR_RE.test(draft.label)
    || CONTROL_CHAR_RE.test(draft.hostname)
    || CONTROL_CHAR_RE.test(draft.username)
    || CONTROL_CHAR_RE.test(draft.sshConfigAlias)
    || CONTROL_CHAR_RE.test(draft.identityFile)
  ) {
    return { ok: false, error: 'Fields cannot contain control characters.' };
  }

  const rawHost = draft.hostname.trim();
  if (rawHost.startsWith('-')) {
    return { ok: false, error: 'Host name cannot start with "-".' };
  }

  const parsed = parseHostEndpointInput(rawHost);
  const hostname = parsed.hostname.trim();
  const username = (draft.username.trim() || parsed.username || '').trim();
  const portText = (draft.port.trim() || parsed.port || '22').trim();
  const alias = draft.sshConfigAlias.trim();
  const identityFile = draft.identityFile.trim();

  if (draft.mode === 'ssh_config') {
    if (!alias) {
      return { ok: false, error: 'Choose or enter an SSH config alias.' };
    }
    if (alias.startsWith('-')) {
      return { ok: false, error: 'SSH config alias cannot start with "-".' };
    }
    if (WHITESPACE_OR_CONTROL_RE.test(alias)) {
      return { ok: false, error: 'SSH config alias cannot contain spaces.' };
    }
  }

  if (!hostname) {
    return { ok: false, error: 'Enter a host name or IP address.' };
  }
  if (hostname.startsWith('-')) {
    return { ok: false, error: 'Host name cannot start with "-".' };
  }
  if (WHITESPACE_OR_CONTROL_RE.test(hostname)) {
    return { ok: false, error: 'Host name cannot contain spaces.' };
  }

  if (!username) {
    return { ok: false, error: 'Enter an SSH user name.' };
  }
  if (username.startsWith('-')) {
    return { ok: false, error: 'SSH user cannot start with "-".' };
  }
  if (WHITESPACE_OR_CONTROL_RE.test(username)) {
    return { ok: false, error: 'SSH user cannot contain spaces.' };
  }

  if (!/^\d+$/.test(portText)) {
    return { ok: false, error: 'Port must be a number between 1 and 65535.' };
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Port must be between 1 and 65535.' };
  }

  const authMethod: SshAuthMethod = draft.mode === 'ssh_config' ? 'ssh_config' : draft.authMethod;
  if (authMethod === 'identity_file') {
    if (!identityFile) {
      return { ok: false, error: 'Enter an identity file path inside ~/.ssh/.' };
    }
    if (identityFile.startsWith('-')) {
      return { ok: false, error: 'Identity file path cannot start with "-".' };
    }
    if (!isAllowedSshIdentityPath(identityFile)) {
      return { ok: false, error: 'Identity file must be located inside ~/.ssh/.' };
    }
  } else if (identityFile && identityFile.startsWith('-')) {
    return { ok: false, error: 'Identity file path cannot start with "-".' };
  }

  const label = draft.label.trim() || (draft.mode === 'ssh_config' ? alias : `${username}@${hostname}`);

  return {
    ok: true,
    value: {
      label,
      hostname,
      username,
      port,
      authMethod,
      identityFile: identityFile ? identityFile : null,
      sshConfigAlias: draft.mode === 'ssh_config' && alias ? alias : null,
    },
  };
}

export function hostActionErrorMessage(failure: unknown, fallback: string): string {
  if (!isServiceError(failure)) return fallback;
  switch (failure.code) {
    case 'ssh_auth_failed':
      return 'SSH authentication failed. Check your SSH user, agent keys, or identity file.';
    case 'ssh_fingerprint_mismatch':
      return 'The server host key did not match. Verify the fingerprint before connecting.';
    case 'ssh_unreachable':
    case 'host_unresponsive':
      return 'Could not reach the SSH server. Check the address, port, and network connection.';
    case 'ssh_unsupported_os':
      return 'Exec remote hosts require a supported 64-bit Linux distribution.';
    case 'ssh_conflict':
      return 'Host settings changed in another window. Refresh and try again.';
    default:
      return fallback;
  }
}


export function isRunnerIdentityMismatch(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && error.code === 'runner_identity_mismatch';
}
