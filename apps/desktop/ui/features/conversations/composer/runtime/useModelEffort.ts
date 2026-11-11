import { useCallback, useSyncExternalStore } from 'react';

import type {
  HarnessModel,
  HarnessModelEffort,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { resolveModelEffort } from '../model/model-effort.js';

const STORAGE_KEY = 'exec.modelEffort';
const MAX_EFFORT_LENGTH = 64;
const listeners = new Set<() => void>();
let chosen: Readonly<Record<string, string>> = read();

function read(): Readonly<Record<string, string>> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const valid: Record<string, string> = {};
    for (const [modelId, effort] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof effort === 'string' && effort !== '' && effort.length <= MAX_EFFORT_LENGTH) {
        valid[modelId] = effort;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Set one model's effort everywhere a Composer can send that model. */
export function setModelEffort(modelId: string, effort: string): void {
  chosen = { ...chosen, [modelId]: effort };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(chosen));
  } catch {
    // A session-only choice is still a usable preference.
  }
  for (const listener of listeners) listener();
}

/**
 * The effort a message to this model should carry right now: the one chosen for it, else its own
 * default, else none. Read at send time, so work that is not sent from a Composer (a spoken request)
 * carries exactly what the Composer would send for the same model.
 */
export function currentModelEffort(model: HarnessModel | null | undefined): string | null {
  return resolveModelEffort(chosen, model).effort;
}

export function useModelEffort(model: HarnessModel | null): {
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  setEffort: (effort: string) => void;
} {
  const store = useSyncExternalStore(subscribe, () => chosen, () => chosen);
  const { efforts, effort } = resolveModelEffort(store, model);
  const modelId = model?.id ?? null;
  const setEffort = useCallback((next: string) => {
    if (modelId) setModelEffort(modelId, next);
  }, [modelId]);
  return { efforts, effort, setEffort };
}
