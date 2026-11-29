import { invokeFinite } from './client.js';
import { on } from './events.js';
import type { SshHostsChangedPayload } from './event-contract.js';

export const LOCAL_HOST_ID = 'local' as const;

export type SshAuthMethod = 'agent' | 'identity_file' | 'ssh_config';

export type SshHostState =
  | 'unverified'
  | 'verifying'
  | 'bootstrapping'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'fingerprint_changed'
  | 'runner_revoked'
  | 'runner_identity_changed'
  | 'revoking'
  | 'incompatible_version';

export interface SshHostCapabilities {
  sandboxAvailable: boolean;
  sandboxProfile?: string | null;
  computerUseOptIn: boolean;
  computerUseConsentConfirmed?: boolean;
  computerUseReady: boolean;
  browserReady: boolean;
  studioReady: boolean;
  mediaReady: boolean;
}

export interface SshHostSummary {
  id: string;
  label: string;
  hostname: string;
  username: string;
  port: number;
  authMethod: SshAuthMethod;
  identityFile?: string | null;
  sshConfigAlias?: string | null;
  fingerprint?: string | null;
  fingerprintAlgorithm?: string | null;
  runnerInstanceId?: string | null;
  runnerVersion?: string | null;
  enrollmentId?: string | null;
  defaultProjectsDir?: string | null;
  state: SshHostState;
  statusMessage?: string | null;
  lastConnectedAtMs?: number | null;
  capabilities?: SshHostCapabilities;
  pendingConsentRevoke?: boolean;
  revocationPendingAtMs?: number;
}

export interface SshHostsSnapshot {
  revision: number;
  hosts: SshHostSummary[];
}

export interface SshConfigHostEntry {
  alias: string;
  hostname: string;
  username?: string | null;
  port?: number | null;
  identityFile?: string | null;
}

export interface SshHostProbeInput {
  hostname: string;
  username: string;
  port?: number;
  authMethod: SshAuthMethod;
  identityFile?: string | null;
  sshConfigAlias?: string | null;
}

export interface SshHostProbeResult {
  hostname: string;
  resolvedHostname: string;
  port: number;
  username: string;
  fingerprint: string;
  algorithm: string;
  knownHostStatus: 'known' | 'unknown' | 'changed';
  previousFingerprint?: string | null;
}

export interface SshHostConnectInput extends SshHostProbeInput {
  hostId?: string;
  label: string;
  expectedFingerprint: string;
  acceptFingerprintChange?: boolean;
  replaceConfirmed?: boolean;
}

export interface SshHostUpdateInput {
  hostId: string;
  expectedRevision?: number;
  label?: string;
  computerUseOptIn?: boolean;
}

export interface HostBrowseEntry {
  name: string;
  path: string;
  isDir: boolean;
  isGitRepo?: boolean;
}

export interface HostBrowseResult {
  path: string;
  parentPath: string | null;
  homePath: string;
  entries: HostBrowseEntry[];
}

export interface LoopMcpGrant {
  id: string;
  loopId: string;
  serverId: string;
  serverName: string;
  serverType: 'stdio' | 'http';
  grantedAtMs: number;
  revokedAtMs?: number | null;
  version: number;
}

const REMOTE_ID_RE = /^(ssh_[0-9a-f]{16})(?:__|~|::)(.+)$/;
const REMOTE_PATH_RE = /^\/__exec_ssh__\/(ssh_[0-9a-f]{16})(\/.*)?$/;

export function extractHostIdFromId(value: string | null | undefined): string {
  if (!value) return LOCAL_HOST_ID;
  const pathMatch = REMOTE_PATH_RE.exec(value);
  if (pathMatch?.[1]) return pathMatch[1];
  const idMatch = REMOTE_ID_RE.exec(value);
  return idMatch?.[1] ?? LOCAL_HOST_ID;
}

export function isRemoteHostId(hostId: string | null | undefined): boolean {
  return Boolean(hostId && hostId !== LOCAL_HOST_ID && hostId.startsWith('ssh_'));
}

export function isRemoteQualifiedPath(path: string | null | undefined): boolean {
  return Boolean(path && REMOTE_PATH_RE.test(path));
}

export function toVirtualRemotePath(hostId: string, remotePath: string): string {
  if (!isRemoteHostId(hostId) || REMOTE_PATH_RE.test(remotePath)) return remotePath;
  const normalized = remotePath.startsWith('/') ? remotePath : `/${remotePath}`;
  return `/__exec_ssh__/${hostId}${normalized}`;
}

export function formatHostDisplayPath(path: string | null | undefined): string {
  if (!path) return '';
  const match = REMOTE_PATH_RE.exec(path);
  if (!match) return path;
  return match[2] && match[2].length > 0 ? match[2] : '/';
}

export const listSshHosts = (): Promise<SshHostsSnapshot> =>
  invokeFinite<SshHostsSnapshot>('ssh_hosts_list');

export const listSshConfigHosts = (): Promise<{ entries: SshConfigHostEntry[] }> =>
  invokeFinite<{ entries: SshConfigHostEntry[] }>('ssh_hosts_config_list');

export const probeSshHost = (input: SshHostProbeInput): Promise<SshHostProbeResult> =>
  invokeFinite<SshHostProbeResult>('ssh_hosts_probe', {
    hostname: input.hostname,
    username: input.username,
    port: input.port ?? 22,
    auth_method: input.authMethod,
    ...(input.identityFile ? { identity_file: input.identityFile } : {}),
    ...(input.sshConfigAlias ? { ssh_config_alias: input.sshConfigAlias } : {}),
  });

export const connectSshHost = (input: SshHostConnectInput): Promise<SshHostsSnapshot> =>
  invokeFinite<SshHostsSnapshot>('ssh_hosts_connect', {
    ...(input.hostId ? { host_id: input.hostId } : {}),
    label: input.label,
    hostname: input.hostname,
    username: input.username,
    port: input.port ?? 22,
    auth_method: input.authMethod,
    expected_fingerprint: input.expectedFingerprint,
    accept_fingerprint_change: Boolean(input.acceptFingerprintChange),
    ...(input.replaceConfirmed ? { replace_confirmed: true } : {}),
    ...(input.identityFile ? { identity_file: input.identityFile } : {}),
    ...(input.sshConfigAlias ? { ssh_config_alias: input.sshConfigAlias } : {}),
  });

export const updateSshHost = (input: SshHostUpdateInput): Promise<SshHostsSnapshot> =>
  invokeFinite<SshHostsSnapshot>('ssh_hosts_update', {
    host_id: input.hostId,
    ...(input.expectedRevision === undefined ? {} : { expected_revision: input.expectedRevision }),
    ...(input.label === undefined ? {} : { label: input.label }),
    ...(input.computerUseOptIn === undefined ? {} : { computer_use_opt_in: input.computerUseOptIn }),
  });

export const disconnectSshHost = (hostId: string): Promise<SshHostsSnapshot> =>
  invokeFinite<SshHostsSnapshot>('ssh_hosts_disconnect', { host_id: hostId });

export const removeSshHost = (hostId: string, forgetLocally = false): Promise<SshHostsSnapshot> =>
  invokeFinite<SshHostsSnapshot>('ssh_hosts_remove', {
    host_id: hostId,
    revoke_remote: !forgetLocally,
    ...(forgetLocally ? { forget_locally: true } : {}),
  });

export const browseHostDirectory = (hostId: string, path?: string): Promise<HostBrowseResult> =>
  isRemoteHostId(hostId)
    ? invokeFinite<HostBrowseResult>('ssh_hosts_browse_dir', {
        host_id: hostId,
        ...(path ? { path: formatHostDisplayPath(path) } : {}),
      })
    : invokeFinite<HostBrowseResult>('browse_host_dir', path ? { path } : {});

export const invokeOnHost = <T>(
  hostId: string,
  operation: string,
  payload: Record<string, unknown> = {},
): Promise<T> =>
  isRemoteHostId(hostId)
    ? invokeFinite<T>('ssh_host_invoke', { host_id: hostId, operation, payload })
    : invokeFinite<T>(operation, payload);

export const onSshHostsChanged = (handler: (payload: SshHostsChangedPayload) => void) =>
  on('exec://ssh-hosts-changed', handler);
