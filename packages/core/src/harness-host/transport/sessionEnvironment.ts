import { isAbsolute, normalize, sep } from 'node:path';

import type { PlanningEnvironment, WorkerDelegationEnvironment } from '../adapter.js';
import { delegationEnvironmentForChild } from './delegationEnvironment.js';

/** `EXE-<n>-<slug>`, the plan folder grammar shared with the Rust parser. */
const PLAN_FOLDER = /^EXE-[1-9][0-9]{0,8}-[a-z0-9-]{1,40}$/;
const MAX_PATH_BYTES = 4 * 1024;

/**
 * The fixed environment a vendor child receives from Exec: the delegation
 * controls and the plan folder. A plan directory needs no Run, no file identity,
 * and no delegation, so Plan mode never depends on a control Run.
 */
export function sessionEnvironmentForChild(
  environments: {
    readonly delegation?: WorkerDelegationEnvironment;
    readonly planning?: PlanningEnvironment;
  },
  inheritedPath: string | undefined,
): Record<string, string> | undefined {
  const delegation = delegationEnvironmentForChild(environments.delegation, inheritedPath);
  if (environments.planning === undefined) return delegation;
  return {
    ...delegation,
    EXEC_PLANNING_DIR: validatePlanningDirectory(environments.planning.directory),
  };
}

function validatePlanningDirectory(directory: string): string {
  if (Buffer.byteLength(directory) > MAX_PATH_BYTES || !isAbsolute(directory)) {
    throw new Error('Invalid planning directory.');
  }
  if (directory.split(/[\\/]+/).some((part) => part === '.' || part === '..')) {
    throw new Error('Invalid planning directory.');
  }
  const parts = normalize(directory).split(sep).filter(Boolean);
  const suffix = parts.slice(-3);
  // The plan folder is committed with the repository, so it outlives any Run.
  if (suffix.length !== 3
    || suffix[0] !== '.exec'
    || suffix[1] !== 'plans'
    || !PLAN_FOLDER.test(suffix[2])) {
    throw new Error('Invalid planning directory.');
  }
  return normalize(directory);
}
