import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  isRemoteHostId,
  type SshHostSummary,
} from '../../../../entities/ssh-host/public.js';
import type { PromptDestinationOptions } from './prompt-destination.js';

export interface ComposerHostPinInput {
  layout?: 'home' | 'docked';
  hostId?: string | null;
  destination?: PromptDestinationOptions;
  activeConversationId: string | null;
  selectedRepositoryId?: string | null;
  fenceKey?: string | null;
}

const EMBEDDED_SSH_ID_RE = /(ssh_[0-9a-f]{16})(?:__|~|::)/;

/** Resolves the pinned host for an existing project chat or worktree conversation. */
export function resolveComposerPinnedHostId(input: ComposerHostPinInput): string | null {
  if ((input.layout ?? 'docked') === 'home') return null;
  if (input.hostId) return input.hostId;

  const candidates = [
    input.destination?.threadId,
    input.activeConversationId,
    input.selectedRepositoryId,
  ];
  for (const candidate of candidates) {
    const extracted = extractHostIdFromId(candidate);
    if (isRemoteHostId(extracted)) return extracted;
  }

  if (input.fenceKey) {
    const embedded = EMBEDDED_SSH_ID_RE.exec(input.fenceKey);
    if (embedded?.[1]) return embedded[1];
  }

  if (input.destination?.threadId) return LOCAL_HOST_ID;
  return null;
}

export function formatOfflineHostNotice(
  hostId: string,
  host: SshHostSummary | null,
): string {
  const displayName = host?.label?.trim()
    || (host ? `${host.username}@${host.hostname}` : hostId);
  return `Can't reach ${displayName}. Reconnect in Settings > Hosts.`;
}
