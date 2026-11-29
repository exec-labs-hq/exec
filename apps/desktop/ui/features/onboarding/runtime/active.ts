import { useSyncExternalStore } from 'react';

/**
 * Shared onboarding and voice-unlock state for the Console shell.
 *
 * Why a store: the voice overlays live in the Console's composition and onboarding in its own
 * feature, with no shared parent state. Voice starts locked (`voiceUnlocked = false`) at module
 * load (default-deny) and turns true only while a signed-in, onboarded account holds the lease.
 */
let active = false;
let voiceUnlocked = false;
const activeListeners = new Set<() => void>();
const voiceListeners = new Set<() => void>();

export function setOnboardingActive(next: boolean): void {
  if (active === next) return;
  active = next;
  for (const listener of activeListeners) listener();
}

export function setVoiceUnlocked(next: boolean): void {
  if (voiceUnlocked === next) return;
  voiceUnlocked = next;
  for (const listener of voiceListeners) listener();
}

export function resetVoiceLeaseStateForTest(): void {
  setOnboardingActive(false);
  setVoiceUnlocked(false);
}

const subscribeActive = (listener: () => void): (() => void) => {
  activeListeners.add(listener);
  return () => { activeListeners.delete(listener); };
};

const subscribeVoice = (listener: () => void): (() => void) => {
  voiceListeners.add(listener);
  return () => { voiceListeners.delete(listener); };
};
export const isOnboardingActive = (): boolean => active;

export function useOnboardingActive(): boolean {
  return useSyncExternalStore(subscribeActive, () => active, () => false);
}

export function useVoiceUnlocked(): boolean {
  return useSyncExternalStore(subscribeVoice, () => voiceUnlocked, () => false);
}
