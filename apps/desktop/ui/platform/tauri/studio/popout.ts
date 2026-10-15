import { emitTo } from '@tauri-apps/api/event';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** What a canvas window reports back to the console about its tab. */
export interface StudioPopoutTabChange {
  tabId: string;
  title?: string;
  pageId?: string | null;
  slug?: string;
  draft?: boolean;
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
