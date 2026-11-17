import type { HarnessInventory } from '../../../entities/harness/model/inventory.js';
import { invokeHarness } from '../client.js';
import { isBrowserPreview, mockCommand } from '../runtime.js';

export type HarnessConnectionStatus =
  | 'ready'
  | 'sign_in_required'
  | 'billing_required'
  | 'quota_exceeded'
  | 'not_installed'
  | 'configuration_error'
  | 'unavailable';

export interface HarnessConnectionCheck {
  harnessId: string;
  status: HarnessConnectionStatus;
  ok: boolean;
  headline: string;
  message: string;
  suggestedAction?: 'sign_in' | 'api_key' | 'billing' | 'install' | 'retry';
  modelUsed?: string;
  latencyMs: number;
  checkedAtMs: number;
}

export interface HarnessVerifyConnectionResult {
  check: HarnessConnectionCheck;
  inventory: HarnessInventory;
}

/** The code Native answers when it has no reviewed installer for an agent. */
export const HARNESS_INSTALL_UNAVAILABLE = 'harness_install_unavailable';

/**
 * Open the person's Terminal and install the agent's latest release.
 *
 * Resolves once the install has been started, not finished. It never enables
 * the agent: enablement stays a separate, verified step.
 */
export const installHarness = (harnessId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('harness_install_agent', { harnessId })
    : invokeHarness('harness_install_agent', { harness_id: harnessId });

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

/** Launch sign-in under the watchdog; the vendor's interactive login continues independently. */
export const startHarnessSignIn = (harnessId: string, targetId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('harness_start_sign_in', { harnessId, targetId })
    : invokeHarness('harness_start_sign_in', { harness_id: harnessId, target_id: targetId });

/** Send a lightweight live ping to verify auth, billing, and inference before or after enabling. */
export const verifyHarnessConnection = (
  harnessId: string,
  enableOnSuccess = false,
): Promise<HarnessVerifyConnectionResult> =>
  isBrowserPreview
    ? Promise.resolve({
      check: {
        harnessId,
        status: 'ready',
        ok: true,
        headline: 'Connected and ready',
        message: 'Test request succeeded and this coding agent is ready to answer.',
        latencyMs: 420,
        checkedAtMs: Date.now(),
      },
      inventory: { op: 'inventory.refresh', items: [] },
    })
    : invokeHarness<HarnessVerifyConnectionResult>('harness_verify_connection', {
      harness_id: harnessId,
      enable_on_success: enableOnSuccess,
    });
