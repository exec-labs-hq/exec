import { emit, emitTo } from '@tauri-apps/api/event';
import { invokeFinite } from '../client.js';
import { devEmit } from '../dev-bus.js';
import { isBrowserPreview } from '../runtime.js';

/** What a canvas window reports back to the console about its tab. */
export interface StudioPopoutTabChange {
  tabId: string;
  title?: string;
  pageId?: string | null;
  slug?: string;
  draft?: boolean;
}

/** Synchronized playhead update between the console timeline and a pop-out player window. */
export interface StudioPlayerPlayheadEvent {
  projectId: string;
  frame: number;
  playing: boolean;
  muted?: boolean;
  source: 'console' | 'popout';
  /** A viewer that just opened asks the editor for its current position; the frame it carries is not a seek. */
  request?: boolean;
}

const unavailable = () => Promise.reject(new Error('Canvas windows are unavailable in the browser preview.'));

/** Console: open the canvas in its own window. `payload` is the tab's identity as JSON. */
export const studioPopoutOpen = (tabId: string, payload: string): Promise<void> =>
  isBrowserPreview ? unavailable() : invokeFinite<void>('studio_popout_open', { tabId, payload });

/** Console: ask the canvas window to settle and come back. */
export const studioPopoutRequestReturn = (tabId: string): Promise<void> =>
  isBrowserPreview ? unavailable() : invokeFinite<void>('studio_popout_request_return', { tabId });

/** Canvas window: its session is closed; hand the tab back and close this window. */
export const studioPopoutReturn = (): Promise<void> =>
  isBrowserPreview ? unavailable() : invokeFinite<void>('studio_popout_return');

/** Canvas window: tell the console a rename, page change or save happened here. */
export const studioPopoutReportTabChange = (change: StudioPopoutTabChange): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : emitTo('console', 'studio://popout-tab-change', change);

/** Console or player pop-out: broadcast synchronized playhead position and playback state to its peer window. */
export const studioPopoutEmitPlayhead = (targetLabel: string, event: StudioPlayerPlayheadEvent): Promise<void> => {
  if (isBrowserPreview) {
    devEmit('studio://player-playhead', event);
    return Promise.resolve();
  }
  return emitTo(targetLabel, 'studio://player-playhead', event);
};

/** Console: tell every open preview of the project, in any window, where the playhead is. */
export const studioPlayheadBroadcast = (event: StudioPlayerPlayheadEvent): Promise<void> => {
  if (isBrowserPreview) {
    devEmit('studio://player-playhead', event);
    return Promise.resolve();
  }
  return emit('studio://player-playhead', event);
};
