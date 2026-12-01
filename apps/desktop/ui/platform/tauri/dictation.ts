import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';

import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/** What the dictation pill shows. It carries no words: the person sees state, not text. */
export type DictationPillName = 'listening' | 'warning' | 'transcribing' | 'inserted' | 'no_field' | 'failed' | 'failed_expired' | 'not_configured';

/** The state to draw. `pill` is `null` while nothing is shown. Mirrors `dictation::overlay::View`. */
export interface DictationView {
  pill: DictationPillName | null;
}

/**
 * A button on a kept or failed state. Mirrors `dictation::dictation_action`.
 * `hold` and `release` pause and resume the unconfigured notice's timeout while it is being read.
 */
export type DictationAction = 'copy' | 'dismiss' | 'retry' | 'open_settings' | 'hold' | 'release';

const HIDDEN: DictationView = { pill: null };

/** Pill only. What to draw now, for a page that opened after the last change. */
export function dictationView(): Promise<DictationView> {
  if (isBrowserPreview) return Promise.resolve(HIDDEN);
  return invokeFinite('dictation_view');
}

/** Pill only. Press one of the pill's buttons. */
export function dictationAct(action: DictationAction): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('dictation_action', { action });
}

export function onDictationView(handler: (view: DictationView) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<DictationView>('dictation:pill', (event) => handler(event.payload), {
    target: getCurrentWebview().label,
  });
}
