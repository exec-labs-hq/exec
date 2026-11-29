export {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  formatHostDisplayPath,
  isRemoteHostId,
  isRemoteQualifiedPath,
  toVirtualRemotePath,
  type HostBrowseEntry,
  type HostBrowseResult,
  type LoopMcpGrant,
  type SshAuthMethod,
  type SshConfigHostEntry,
  type SshHostCapabilities,
  type SshHostConnectInput,
  type SshHostProbeInput,
  type SshHostProbeResult,
  type SshHostState,
  type SshHostSummary,
  type SshHostsSnapshot,
  type SshHostUpdateInput,
} from '../../../platform/tauri/hosts.js';
import type { SshHostState, SshHostSummary } from '../../../platform/tauri/hosts.js';

export interface HostOption {
  id: string;
  label: string;
  detail: string;
  connected: boolean;
  isLocal: boolean;
  state: 'connected' | SshHostState;
  host?: SshHostSummary;
}
