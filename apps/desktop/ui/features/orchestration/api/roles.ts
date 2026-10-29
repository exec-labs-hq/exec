import type { ModelsListResult } from '../../../../../../packages/core/src/harness-host/protocol.js';

import type { Role, RoleInput } from '../model/contracts.js';
import { invokeFinite } from '../../../platform/tauri/client.js';

/** The worker roles Exec ships with. Always available, even offline. */
export const orchestrationBuiltinRoles = (): Promise<Role[]> =>
  invokeFinite('orchestration_builtin_roles');

/** The organization's own worker roles. Empty with no workspace or offline. */
export const orchestrationListRoles = (): Promise<Role[]> =>
  invokeFinite('orchestration_list_roles');

/** Models a managed agent has been seen using, for the role editor's picker. */
export const orchestrationKnownModels = (
  harnessId: string,
): Promise<Array<{ modelId: string; displayName: string }>> =>
  invokeFinite('orchestration_known_models', { harness_id: harnessId });

/** Live model and effort catalog for a role candidate, scoped by native code. */
export const orchestrationWorkerModels = (harnessId: string): Promise<ModelsListResult> =>
  invokeFinite('orchestration_worker_models', { harness_id: harnessId });

export const orchestrationSaveRole = (role: RoleInput): Promise<Role> =>
  invokeFinite('orchestration_save_role', { role });

export const orchestrationDeleteRole = (roleId: string): Promise<void> =>
  invokeFinite('orchestration_delete_role', { role_id: roleId });

/** Save an on-the-fly worker as a reusable organization role. */
export const orchestrationSaveAdhocAsRole = (args: {
  workerId: string;
  name?: string;
}): Promise<Role> =>
  invokeFinite('orchestration_save_adhoc_as_role', {
    worker_id: args.workerId,
    ...(args.name ? { name: args.name } : {}),
  });
