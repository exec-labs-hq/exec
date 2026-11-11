import { useCallback, useEffect, useRef, useState } from 'react';

import {
  voiceSettingsGet,
  voiceSettingsSet,
  type VoicePreferences,
  type VoiceSettingsView,
} from '../../../platform/tauri/voice-settings.js';
import { withPatch } from './model/preferences.js';

/**
 * Loads the saved voice preferences and saves each change as it is made.
 *
 * A change shows at once and is sent as a whole object. Saves are queued, so two quick edits
 * reach the app in the order they were made and the last one wins. If a save fails, the page
 * goes back to what the app really has and says so, rather than showing a choice that is not saved.
 */
export function useVoiceSettings(): {
  view: VoiceSettingsView | null;
  error: string | null;
  update: (patch: Partial<VoicePreferences>) => void;
  dismissError: () => void;
} {
  const [view, setView] = useState<VoiceSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The newest choices, including ones still being saved, so edits compose instead of overwriting.
  const latest = useRef<VoiceSettingsView | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);

  const show = useCallback((next: VoiceSettingsView) => {
    latest.current = next;
    if (mounted.current) setView(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    voiceSettingsGet().then(show, () => {
      if (mounted.current) setError('Could not load your voice settings. Try again.');
    });
    return () => {
      mounted.current = false;
    };
  }, [show]);

  const update = useCallback((patch: Partial<VoicePreferences>) => {
    const current = latest.current;
    if (!current) return;
    const preferences = withPatch(current.preferences, patch);
    show({ ...current, preferences });
    queue.current = queue.current.then(async () => {
      try {
        const saved = await voiceSettingsSet(preferences);
        // Only the newest edit may replace what is on screen. An older save finishing first
        // would otherwise flash the previous choice back for an instant.
        if (latest.current?.preferences === preferences) show(saved);
      } catch {
        if (mounted.current) setError('Could not save that change. Your voice settings are unchanged.');
        try {
          show(await voiceSettingsGet());
        } catch {
          // The page keeps what it shows; the notice above already says the save failed.
        }
      }
    });
  }, [show]);

  const dismissError = useCallback(() => setError(null), []);
  return { view, error, update, dismissError };
}
