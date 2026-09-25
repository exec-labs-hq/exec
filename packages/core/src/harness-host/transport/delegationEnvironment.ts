import { delimiter, isAbsolute, normalize, sep } from 'node:path';

import type { WorkerDelegationEnvironment } from '../adapter.js';

const MAX_CAPABILITY_BYTES = 8 * 1024;
const MAX_PATH_BYTES = 4 * 1024;
const MAX_IDENTITY_BYTES = 512;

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
  const fileIdentity = validateFileIdentity(delegation);
  const planningDirectory = validatePlanningDirectory(delegation, fileIdentity);
  return {
    EXEC_DELEGATION_CAP: delegation.capability,
    EXEC_DAEMON_ENDPOINT: delegation.daemonEndpoint,
    ...(fileIdentity === undefined
      ? {}
      : {
          EXEC_RUN_DIR: fileIdentity.runDir,
          EXEC_RUN_ID: fileIdentity.runId,
          EXEC_WORKER_ID: fileIdentity.workerId,
          EXEC_WORKER_GENERATION: String(fileIdentity.generation),
        }),
    ...(planningDirectory === undefined ? {} : { EXEC_PLANNING_DIR: planningDirectory }),
    ...(delegation.execctlDirectory === undefined
      ? {}
      : { PATH: [delegation.execctlDirectory, inheritedPath ?? ''].filter(Boolean).join(delimiter) }),
  };
}

function validatePlanningDirectory(
  delegation: WorkerDelegationEnvironment,
  fileIdentity: { runId: string; workerId: string } | undefined,
): string | undefined {
  const { planningDirectory } = delegation;
  if (planningDirectory === undefined) return undefined;
  if (fileIdentity === undefined || delegation.worker !== undefined) {
    throw new Error('Planning directory is valid only for a root Run.');
  }
  requireAbsolutePath(planningDirectory, 'planning directory');
  requirePathComponent(fileIdentity.runId, 'run id');
  if (planningDirectory.split(/[\\/]+/).some((part) => part === '.' || part === '..')) {
    throw new Error('Invalid worker planning directory.');
  }
  const parts = normalize(planningDirectory).split(sep).filter(Boolean);
  const suffix = parts.slice(-6);
  if (suffix.length !== 6
    || suffix[0] !== '.exec'
    || suffix[1] !== 'goals'
    || !isSafeGoalSlug(suffix[2])
    || suffix[3] !== 'runs'
    || suffix[4] !== fileIdentity.runId
    || suffix[5] !== 'planning') {
    throw new Error('Invalid worker planning directory.');
  }
  return normalize(planningDirectory);
}

function validateFileIdentity(delegation: WorkerDelegationEnvironment): {
  runDir: string;
  runId: string;
  workerId: string;
  generation: number;
} | undefined {
  const fields = [delegation.runDir, delegation.runId, delegation.workerId, delegation.generation];
  const present = fields.filter((value) => value !== undefined).length;
  if (present === 0) return undefined;
  if (present !== fields.length) throw new Error('Incomplete worker file-control identity.');

  const { runDir, runId, workerId, generation } = delegation;
  if (runDir === undefined || runId === undefined || workerId === undefined || generation === undefined) {
    throw new Error('Incomplete worker file-control identity.');
  }
  requireAbsolutePath(runDir, 'run directory');
  requireText(runId, MAX_IDENTITY_BYTES, 'run id');
  requireText(workerId, MAX_IDENTITY_BYTES, 'worker id');
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error('Invalid worker generation.');
  }
  if (delegation.worker !== undefined
    && (delegation.worker.workerId !== workerId || delegation.worker.generation !== generation)) {
    throw new Error('Worker file-control identity does not match the worker identity.');
  }
  return { runDir, runId, workerId, generation };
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

function requirePathComponent(value: string, label: string): void {
  requireText(value, MAX_IDENTITY_BYTES, label);
  if (value === '.' || value === '..' || /[\\/]/.test(value)) {
    throw new Error(`Invalid worker ${label}.`);
  }
}

function isSafeGoalSlug(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}
