import { invoke } from '@tauri-apps/api/core';
import type { HarnessInventory } from '../../../entities/harness/model/inventory.js';
import { invokeHarness } from '../client.js';
import { isBrowserPreview, mockCommand } from '../runtime.js';

export const setHarnessEnabled = (harnessId: string, enabled: boolean): Promise<HarnessInventory> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_set_enabled', { harness_id: harnessId, enabled });

export const setHarnessExecutablePath = (
  harnessId: string,
  targetId: string,
  executablePath?: string | null,
): Promise<HarnessInventory> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_set_executable_path', {
      harness_id: harnessId,
      target_id: targetId,
      executable_path: executablePath ?? null,
    });

export const openHarnessConfiguration = (harnessId: string, targetId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('harness_open_configuration', { harnessId, targetId })
    : invokeHarness('harness_open_configuration', { harness_id: harnessId, target_id: targetId });

export const setHarnessApiKey = (
  harnessId: string,
  targetId: string,
  apiKey?: string | null,
): Promise<HarnessInventory> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'inventory.refresh', items: [] })
    : invokeHarness<HarnessInventory>('harness_set_api_key', {
      harness_id: harnessId,
      target_id: targetId,
      api_key: apiKey ?? null,
    });

/** Vendor-owned sign-in is person-paced, so it intentionally has no watchdog. */
export const startHarnessSignIn = (harnessId: string, targetId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('harness_start_sign_in', { harnessId, targetId })
    : invoke('harness_start_sign_in', { harness_id: harnessId, target_id: targetId });
