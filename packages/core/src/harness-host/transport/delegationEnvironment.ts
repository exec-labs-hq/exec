import { delimiter, isAbsolute } from 'node:path';

import type { WorkerDelegationEnvironment } from '../adapter.js';

const MAX_CAPABILITY_BYTES = 8 * 1024;
const MAX_PATH_BYTES = 4 * 1024;

/** Converts the daemon's closed contract into child environment variables. */
export function delegationEnvironmentForChild(
  delegation: WorkerDelegationEnvironment | undefined,
  inheritedPath: string | undefined,
): Record<string, string> | undefined {
  if (!delegation) return undefined;
  requireText(delegation.capability, MAX_CAPABILITY_BYTES, 'capability');
  requireAbsolutePath(delegation.daemonEndpoint, 'daemon endpoint');
  if (delegation.execctlDirectory !== undefined) {
    requireAbsolutePath(delegation.execctlDirectory, 'execctl directory');
  }
  return {
    EXEC_DELEGATION_CAP: delegation.capability,
    EXEC_DAEMON_ENDPOINT: delegation.daemonEndpoint,
    ...(delegation.execctlDirectory === undefined
      ? {}
      : { PATH: [delegation.execctlDirectory, inheritedPath ?? ''].filter(Boolean).join(delimiter) }),
  };
}

function requireText(value: string, limit: number, label: string): void {
  if (value.length === 0 || value.length > limit || value.includes('\0')) {
    throw new Error(`Invalid worker ${label}.`);
  }
}

function requireAbsolutePath(value: string, label: string): void {
  requireText(value, MAX_PATH_BYTES, label);
  if (!isAbsolute(value)) throw new Error(`Invalid worker ${label}.`);
}
