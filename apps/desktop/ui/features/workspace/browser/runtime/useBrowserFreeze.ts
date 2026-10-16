import { browserSetFrozen, browserSnapshot } from '../../../../platform/tauri/browser.js';
import {
  useNativePageFreeze,
  type NativePageFreeze,
  type NativePageFreezeOps,
} from '../../../../components/native-page/useNativePageFreeze.js';

export { isPageCovered } from '../../../../components/native-page/useNativePageFreeze.js';

export type BrowserFreeze = NativePageFreeze;

const BROWSER_PAGE: NativePageFreezeOps = { snapshot: browserSnapshot, setFrozen: browserSetFrozen };

/** A browser tab's page steps aside for app UI that covers it. See `useNativePageFreeze`. */
export function useBrowserFreeze(
  label: string,
  pageRef: React.RefObject<HTMLElement | null>,
  opened = true,
): BrowserFreeze {
  return useNativePageFreeze(label, pageRef, opened, BROWSER_PAGE);
}
