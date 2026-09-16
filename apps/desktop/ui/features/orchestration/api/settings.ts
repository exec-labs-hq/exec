import type { OrchestrationSettings } from '../model/contracts.js';
import { invokeFinite } from '../../../platform/tauri/client.js';

export const orchestrationGetSettings = (): Promise<OrchestrationSettings> =>
  invokeFinite('orchestration_get_settings');

export const orchestrationUpdateSettings = (
  settings: OrchestrationSettings,
): Promise<OrchestrationSettings> =>
  invokeFinite('orchestration_update_settings', { settings });
