import { invokeFinite } from './client.js';

export interface OnboardingStatusView {
  completed: boolean;
}

/** True when running inside a Tauri webview (desktop app or Playwright Tauri host). */
export function hasTauriOnboardingStore(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Reads the authoritative device-local onboarding status from `app_data_dir/onboarding-state.json`.
 * Returns `null` outside a Tauri runtime (browser preview / JSDOM unit tests without a Tauri host).
 */
export function onboardingStateGet(accountId: string): Promise<OnboardingStatusView | null> {
  if (!hasTauriOnboardingStore()) {
    return Promise.resolve(null);
  }
  return invokeFinite<OnboardingStatusView>('onboarding_state_get', { account_id: accountId });
}

/**
 * Atomically persists onboarding completion for `accountId` into `app_data_dir/onboarding-state.json`.
 * Returns `false` outside a Tauri runtime.
 */
export async function onboardingStateMarkDone(accountId: string): Promise<boolean> {
  if (!hasTauriOnboardingStore()) {
    return false;
  }
  const view = await invokeFinite<OnboardingStatusView>('onboarding_state_mark_done', { account_id: accountId });
  return view.completed;
}
