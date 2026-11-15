import type { UiValue } from './types.js';
import { plainObject } from './values.js';

const MAX_VIEWS = 100;
const MAX_STATE_KEYS = 64;
const MAX_STRING_VALUE = 2_000;
const MAX_ARRAY_VALUE = 500;
const MAX_VALUE_DEPTH = 8;
const store = new Map<string, Record<string, UiValue>>();

function boundValue(value: UiValue, depth = 0): UiValue {
  if (typeof value === 'string') return value.slice(0, MAX_STRING_VALUE);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_VALUE_DEPTH) return null;
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY_VALUE).map((entry) => boundValue(entry, depth + 1));
  const out = plainObject();
  for (const [k, v] of Object.entries(value).slice(0, MAX_STATE_KEYS)) out[k] = boundValue(v, depth + 1);
  return out;
}

/** Pure read without changing LRU order (safe during React render). */
export const peekViewState = (key: string): Record<string, UiValue> => store.get(key) ?? {};

/**
 * What people changed in a view, kept by message and view number. A transcript row can unmount (tab
 * switch, streaming turning into a settled message) and the view must come back as it was left.
 * Bounded by LRU recency and per-value size so a long session cannot grow without limit.
 */
export function readViewState(key: string): Record<string, UiValue> {
  const hit = store.get(key);
  if (!hit) return {};
  store.delete(key);
  store.set(key, hit);
  return hit;
}

export function writeViewState(key: string, values: Record<string, UiValue>): void {
  const bounded = plainObject();
  for (const [name, value] of Object.entries(values).slice(0, MAX_STATE_KEYS)) bounded[name] = boundValue(value);
  store.delete(key);
  store.set(key, bounded);
  for (const oldest of store.keys()) {
    if (store.size <= MAX_VIEWS) break;
    store.delete(oldest);
  }
}

export const clearViewState = (): void => store.clear();
export const clearViewStateForTests = clearViewState;
