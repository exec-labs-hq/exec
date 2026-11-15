import type { UiValue } from './types.js';

const MAX_VIEWS = 100;
const store = new Map<string, Record<string, UiValue>>();

/**
 * What people changed in a view, kept by message and view number. A transcript row can unmount (tab
 * switch, streaming turning into a settled message) and the view must come back as it was left.
 * Bounded, oldest first, so a long session cannot grow it without limit.
 */
export const readViewState = (key: string): Record<string, UiValue> => store.get(key) ?? {};

export function writeViewState(key: string, values: Record<string, UiValue>): void {
  store.delete(key);
  store.set(key, values);
  for (const oldest of store.keys()) {
    if (store.size <= MAX_VIEWS) break;
    store.delete(oldest);
  }
}

export const clearViewStateForTests = (): void => store.clear();
