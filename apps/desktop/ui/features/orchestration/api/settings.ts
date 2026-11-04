import type { OrchestrationSettings } from '../model/contracts.js';
import { invokeFinite } from '../../../platform/tauri/client.js';

const listeners = new Set<(settings: OrchestrationSettings) => void>();
export function subscribeOrchestrationSettings(listener: (settings: OrchestrationSettings) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const orchestrationGetSettings = (): Promise<OrchestrationSettings> =>
  invokeFinite('orchestration_get_settings');

export const orchestrationUpdateSettings = async (
  settings: OrchestrationSettings,
): Promise<OrchestrationSettings> => {
  const confirmed = await invokeFinite<OrchestrationSettings>('orchestration_update_settings', { settings });
  for (const listener of listeners) listener(confirmed);
  return confirmed;
};
