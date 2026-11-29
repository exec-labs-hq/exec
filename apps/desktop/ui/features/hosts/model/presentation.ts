import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  isRemoteHostId,
  type SshHostState,
  type SshHostSummary,
} from '../../../entities/ssh-host/public.js';
import type { SettingsStatusTone } from '../../settings/primitives/public.js';

export interface HostStatePresentation {
  label: string;
  tone: SettingsStatusTone;
  online: boolean;
  dotClass: string;
}

/**
 * Resolves bare SSH host IDs (`ssh_...`), composite entity IDs (`ssh_...__...`),
 * and virtual remote paths (`/__exec_ssh__/ssh_.../...`) to a canonical host ID.
 */
export function resolveHostId(value: string | null | undefined): string {
  if (!value || value === LOCAL_HOST_ID) return LOCAL_HOST_ID;
  const extracted = extractHostIdFromId(value);
  if (extracted !== LOCAL_HOST_ID) return extracted;
  return isRemoteHostId(value) ? value : LOCAL_HOST_ID;
}

export function hostStatePresentation(state: SshHostState | null | undefined): HostStatePresentation {
  switch (state) {
    case 'connected':
      return { label: 'Connected', tone: 'success', online: true, dotClass: 'bg-success' };
    case 'reconnecting':
      return { label: 'Reconnecting', tone: 'attention', online: false, dotClass: 'bg-act' };
    case 'bootstrapping':
      return { label: 'Setting up', tone: 'attention', online: false, dotClass: 'bg-act' };
    case 'verifying':
      return { label: 'Verifying', tone: 'attention', online: false, dotClass: 'bg-act' };
    case 'incompatible_version':
      return { label: 'Update required', tone: 'attention', online: false, dotClass: 'bg-act' };
    case 'fingerprint_changed':
      return { label: 'Host key changed', tone: 'danger', online: false, dotClass: 'bg-danger' };
    case 'revoking':
      return { label: 'Revoking...', tone: 'attention', online: false, dotClass: 'bg-act' };
    case 'runner_identity_changed':
      return { label: 'Runner changed', tone: 'danger', online: false, dotClass: 'bg-danger' };
    case 'runner_revoked':
      return { label: 'Access revoked', tone: 'danger', online: false, dotClass: 'bg-danger' };
    case 'unverified':
      return { label: 'Unverified', tone: 'neutral', online: false, dotClass: 'bg-muted-foreground/50' };
    case 'disconnected':
    default:
      return { label: 'Offline', tone: 'neutral', online: false, dotClass: 'bg-muted-foreground/50' };
  }
}

export function hostCapabilityTokens(host: SshHostSummary): string[] {
  const caps = host.capabilities;
  const items: string[] = [];
  if (caps?.sandboxAvailable) {
    items.push(caps.sandboxProfile ? `Sandbox (${caps.sandboxProfile})` : 'Sandbox ready');
  }
  if (caps?.browserReady) items.push('Browser ready');
  if (caps?.mediaReady) items.push('Media ready');
  if (caps?.studioReady) items.push('Studio ready');
  if (host.pendingConsentRevoke) {
    items.push('Linux display revocation pending');
  } else if (caps?.computerUseReady) {
    items.push(caps.computerUseConsentConfirmed && caps.computerUseOptIn ? 'Linux display allowed' : 'Linux display available');
  }
  if (items.length === 0) items.push('Linux SSH runner');
  return items;
}
