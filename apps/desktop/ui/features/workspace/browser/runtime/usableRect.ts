import { browserSetBounds } from '../../../../platform/tauri/browser.js';
import type { NativePageRect } from '../../../../components/native-page/useNativePageBounds.js';

/** A hole is usable only with real size. A zero or unmeasured hole is never guessed at. */
export function usableRect(rect: NativePageRect | null): NativePageRect | null {
  return rect && rect.width > 0 && rect.height > 0 ? rect : null;
}

/** Bounds updates for a collapsed hole are dropped; the next real size self-heals the page. */
export function setUsableBounds(label: string, rect: NativePageRect): Promise<unknown> {
  return usableRect(rect) ? browserSetBounds(label, rect) : Promise.resolve();
}
