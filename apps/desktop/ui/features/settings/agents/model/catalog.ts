import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { SettingsStatusTone } from '../../primitives/public.js';

export function readinessCopy(item: HarnessInventoryItem): string {
  switch (item.readiness) {
    case 'ready': return item.enabled ? 'Enabled' : 'Disabled';
    case 'not_installed': return 'Not installed';
    case 'needs_sign_in': return 'Needs sign-in';
    case 'incompatible': return 'Update required';
    case 'error': return 'Unavailable';
  }
}

/** Status label reflecting enablement and readiness without internal terms. */
export function readinessLabel(item: HarnessInventoryItem): string {
  return item.readiness === 'ready' ? (item.enabled ? 'Enabled' : 'Disabled') : readinessCopy(item);
}

export function readinessTone(item: HarnessInventoryItem): SettingsStatusTone {
  if (item.readiness !== 'ready') return 'attention';
  return item.enabled ? 'success' : 'neutral';
}

export function targetAction(target: HarnessInventoryItem['configuration'][number]): string {
  switch (target.kind) {
    case 'api_key': return 'Add key';
    case 'executable_path': return 'Choose';
    case 'file': return 'Open';
    case 'sign_in': return 'Sign in';
    case 'native_command': return 'Open';
    case 'integration': return 'Set up';
  }
}

export function targetState(target: HarnessInventoryItem['configuration'][number]): string {
  return target.satisfied ? (target.kind === 'file' ? 'Available' : 'Configured') : 'Needs setup';
}

export function capabilitySummary(item: HarnessInventoryItem): string[] {
  const capabilities = [
    item.capabilities.persistentSessions ? 'Persistent sessions' : 'Task runs',
    'Streaming activity',
  ];
  if (item.capabilities.approvals !== 'none') capabilities.push('Native approvals');
  if (item.capabilities.executableCommands) capabilities.push('Native commands');
  if (item.capabilities.persistentSessions) capabilities.push('Resume');
  return capabilities;
}

export function versionLine(item: HarnessInventoryItem): string {
  return item.version ? `Version ${item.version}` : 'Version unavailable';
}
