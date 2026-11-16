import { useSyncExternalStore } from 'react';

const KEY = 'exec.voice.floatingWidget';
const CHANGED = 'exec:voice-floating-widget';

function read(): boolean {
  try { return window.localStorage.getItem(KEY) !== 'false'; }
  catch { return true; }
}

function subscribe(changed: () => void): () => void {
  const stored = (event: StorageEvent): void => { if (event.key === KEY || event.key === null) changed(); };
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', stored);
  return () => { window.removeEventListener(CHANGED, changed); window.removeEventListener('storage', stored); };
}

/** This device's idle shortcut preference never changes microphone or live call state. */
export function useVoiceLauncherPreference(): { enabled: boolean; setEnabled: (enabled: boolean) => void } {
  const enabled = useSyncExternalStore(subscribe, read, () => true);
  return { enabled, setEnabled: (next) => {
    try { window.localStorage.setItem(KEY, String(next)); }
    catch { return; }
    window.dispatchEvent(new Event(CHANGED));
  } };
}
